import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { uploadToCloudinary } from '../common/cloudinary';
import {
  QUESTION_EXTRACTION_PROMPT,
  assignSectionOrder,
  collectExtractedQuestions,
  continuationPrompt,
  emptyTally,
  parseJsonBlock,
  readUploadedDocument,
  splitForExtraction,
} from './question-extraction';

/**
 * Attempts per model call. Free model tiers cap requests per minute, and a long
 * paper is split into several calls, so a rate limit here is expected rather
 * than exceptional — one 429 should not fail the whole upload.
 */
const EXTRACTION_ATTEMPTS = 4;
const EXTRACTION_BACKOFF_MS = 2000;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A provider answering 429 usually says how long to wait. Honour it. */
function retryAfterMs(err: any): number {
  const raw = err?.headers?.['retry-after']
    ?? err?.headers?.get?.('retry-after')
    ?? err?.response?.headers?.['retry-after'];
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 30_000) : 0;
}

/**
 * The environment ships values like "your-openai-api-key". Sending one to a
 * provider turns a setup mistake into a confusing 401, so treat it as unset.
 */
function isPlaceholder(value: string): boolean {
  return /^(your[-_]|changeme|placeholder|<)/i.test((value ?? '').trim());
}

@Injectable()
export class CbtService {
  constructor(private prisma: PrismaService) {}

  private ok(data: any = null, message = 'Success') {
    return { success: true, data, message };
  }

  /**
   * Stores a question image on Cloudinary.
   *
   * This used to write to ./uploads/cbt-images on the server's own disk, which
   * is ephemeral on the host we deploy to: the file survived until the next
   * deploy or restart, and then every question referencing it broke — on the
   * web and on the desktop alike, since both load the image from the server.
   * Every other upload in the app already goes to Cloudinary for this reason.
   */
  async saveCbtImage(file: Express.Multer.File) {
    if (!file?.buffer?.length) throw new BadRequestException('No image uploaded');
    if (!file.mimetype?.startsWith('image/')) {
      throw new BadRequestException('Only image files can be inserted into a question');
    }
    const url = await uploadToCloudinary(file, 'florieren/cbt');
    return this.ok({ url }, 'Image uploaded');
  }

  async getAvailableTests(user: any) {
    const student = await this.prisma.student.findUnique({ where: { userId: BigInt(user.id) } });
    const now = new Date();
    const tests = await this.prisma.cbtTest.findMany({
      where: { classRoomId: student?.classRoomId },
      include: { 
        subject: true, 
        _count: { select: { questions: true } } 
      },
      orderBy: { title: 'asc' }
    });

    const data = await Promise.all(tests.map(async test => {
      // Enforce time window: if startTime/endTime are set, block access outside the window
      const withinWindow = this.isWithinSchedule(test.startTime, test.endTime, now);
      if (!withinWindow) return null;   // filtered below

      const result = await this.prisma.cbtResult.findUnique({ 
        where: { testId_studentId: { testId: test.id, studentId: student!.id } } 
      });
      return { 
        id: test.id.toString(),
        title: test.title,
        course: test.subject?.name,
        question_count: test._count.questions,
        duration: test.durationMin,
        completed: !!result,
        score: result ? Number(result.score) : undefined,
        percentage: result ? Number(result.percentage) : undefined,
        startTime: test.startTime,
        endTime: test.endTime,
      };
    }));
    return this.ok(data.filter(Boolean));
  }

  /** Returns true only when the current time falls within [startTime, endTime].
   *  If both are null the test has no schedule and is NOT accessible (staff hasn't set it yet). */
  private isWithinSchedule(startTime: Date | null, endTime: Date | null, now: Date): boolean {
    if (!startTime || !endTime) return false;
    return now >= startTime && now <= endTime;
  }

  async startTest(user: any, course: string) {
    const student = await this.prisma.student.findUnique({ where: { userId: BigInt(user.id) } });
    const test = await this.prisma.cbtTest.findFirst({ 
      where: {
        classRoomId: student?.classRoomId ?? null,
        subject: { name: { contains: course } },
      },
      include: { questions: true }
    });
    if (!test) throw new NotFoundException('Test not found');

    // Enforce time window
    const now = new Date();
    if (!this.isWithinSchedule(test.startTime, test.endTime, now)) {
      throw new ForbiddenException('This CBT is not currently available. Please check the scheduled time.');
    }

    const result = await this.prisma.cbtResult.findUnique({ 
      where: { testId_studentId: { testId: test.id, studentId: student!.id } } 
    });
    if (result) throw new ForbiddenException('You have already completed this test');

    // Fetch questions ordered by sectionOrder then id so sections are stable
    const allQuestions = await this.prisma.cbtQuestion.findMany({
      where: { testId: test.id },
      orderBy: [{ sectionOrder: 'asc' }, { id: 'asc' }],
    });

    // Seeded shuffle WITHIN each section only — sections stay in order
    const seed = Number(BigInt(user.id) % BigInt(1000000));

    // Group by sectionOrder
    const sectionMap = new Map<number, typeof allQuestions>();
    for (const q of allQuestions) {
      const order = q.sectionOrder ?? 0;
      if (!sectionMap.has(order)) sectionMap.set(order, []);
      sectionMap.get(order)!.push(q);
    }

    // Shuffle within each section using the student seed
    const shuffled: typeof allQuestions = [];
    for (const [, group] of [...sectionMap.entries()].sort((a, b) => a[0] - b[0])) {
      const shuffledGroup = [...group].sort((a, b) => {
        const ha = Math.sin(seed + Number(a.id)) * 10000;
        const hb = Math.sin(seed + Number(b.id)) * 10000;
        return (ha - Math.floor(ha)) - (hb - Math.floor(hb));
      });
      shuffled.push(...shuffledGroup);
    }

    return this.ok({ 
      id: test.id.toString(),
      title: test.title, 
      questions: shuffled.map(q => ({
        id: q.id.toString(),
        question: q.question,
        options: [q.optionA, q.optionB, q.optionC, q.optionD].filter(Boolean),
        sectionLabel: q.sectionLabel ?? null,
        sectionOrder: q.sectionOrder,
      })), 
      total_questions: shuffled.length, 
      duration: test.durationMin, 
      remaining_time: test.durationMin * 60 
    });
  }

  async submitAnswer(user: any, body: any) {
    const { question_id, answer } = body;
    const student = await this.prisma.student.findUnique({ where: { userId: BigInt(user.id) } });
    if (!student) throw new NotFoundException('Student not found');

    const existing = await this.prisma.cbtAnswer.findUnique({
      where: { studentId_questionId: { studentId: student.id, questionId: BigInt(question_id) } },
    });
    if (existing) {
      await this.prisma.cbtAnswer.update({
        where: { id: existing.id },
        data: { selected: answer },
      });
    } else {
      await this.prisma.cbtAnswer.create({
        data: { studentId: student.id, questionId: BigInt(question_id), selected: answer },
      });
    }
    return this.ok(null, 'Answer submitted');
  }

  async submitTest(user: any, course: string) {
    const student = await this.prisma.student.findUnique({ where: { userId: BigInt(user.id) } });
    const test = await this.prisma.cbtTest.findFirst({ 
      where: {
        classRoomId: student?.classRoomId ?? null,
        subject: { name: { contains: course } },
      },
      include: { questions: true }
    });
    if (!test || !student) throw new NotFoundException('Test or Student not found');

    const answers = await this.prisma.cbtAnswer.findMany({ 
      where: { studentId: student.id, questionId: { in: test.questions.map(q => q.id) } } 
    });

    let score = 0;
    const byQuestion = new Map(test.questions.map(q => [q.id.toString(), q.answer]));
    for (const ans of answers) {
      if (ans.selected === byQuestion.get(ans.questionId.toString())) score++;
    }

    const percentage = test.questions.length ? (score / test.questions.length) * 100 : 0;
    
    await this.prisma.cbtResult.upsert({
      where: { testId_studentId: { testId: test.id, studentId: student.id } },
      update: { score, percentage },
      create: { testId: test.id, studentId: student.id, score, percentage }
    });

    return this.ok({ score, percentage }, 'Test submitted successfully');
  }

  async getStudentResults(user: any) {
    const student = await this.prisma.student.findUnique({ where: { userId: BigInt(user.id) } });
    const results = await this.prisma.cbtResult.findMany({ 
      where: { studentId: student?.id }, 
      orderBy: { submittedAt: 'desc' },
      include: { test: true }
    });
    return this.ok(results.map(r => ({ ...r, id: r.id.toString(), test_title: r.test.title })));
  }

  async getStaffExams(user: any) {
    const tests = await this.prisma.cbtTest.findMany({
      include: { classRoom: true, subject: true, _count: { select: { questions: true } } },
      orderBy: { createdAt: 'desc' }
    });
    return this.ok(tests.map(t => ({
      id: t.id.toString(),
      title: t.title,
      class: t.classRoom?.name,
      course: t.subject?.name,
      duration: t.durationMin,
      questionCount: t._count.questions,
      startTime: t.startTime ?? null,
      endTime: t.endTime ?? null,
    })));
  }

  async updateTestSchedule(id: string, startTime: string | null, endTime: string | null) {
    const test = await this.prisma.cbtTest.findUnique({ where: { id: BigInt(id) } });
    if (!test) throw new NotFoundException('Test not found');

    const start = startTime ? new Date(startTime) : null;
    const end = endTime ? new Date(endTime) : null;

    if (start && end && start >= end) {
      throw new BadRequestException('Start time must be before end time');
    }

    await this.prisma.cbtTest.update({
      where: { id: BigInt(id) },
      data: { startTime: start, endTime: end },
    });
    return this.ok(null, 'Schedule updated successfully');
  }

  async updateTest(id: string, body: any) {
    const course = body.course?.trim();
    if (!course) {
      throw new BadRequestException('Course is required');
    }

    const test = await this.prisma.cbtTest.findUnique({
      where: { id: BigInt(id) },
      include: { classRoom: true },
    });
    if (!test) throw new NotFoundException('Test not found');

    const subject = await this.prisma.subject.findFirst({ where: { name: course } });
    if (!subject) {
      throw new BadRequestException(`Subject "${course}" not found`);
    }

    const title = `${subject.name}${test.classRoom?.name ? ` — ${test.classRoom.name}` : ''}`;

    await this.prisma.cbtTest.update({
      where: { id: test.id },
      data: { subjectId: subject.id, title },
    });

    await this.prisma.cbtQuestion.updateMany({
      where: { testId: test.id },
      data: { subjectId: subject.id },
    });

    return this.ok(null, 'Test updated successfully');
  }

  async createQuestion(user: any, body: any) {
    const staffUserId = BigInt(user.authUserId ?? user.userId ?? user.id);
    const staff = await this.prisma.staff.findFirst({ where: { userId: staffUserId } });

    let testId: bigint;
    let resolvedSubjectId: bigint | undefined;

    if (body.test_id) {
      testId = BigInt(body.test_id);
    } else {
      const { course, class: className } = body;
      if (!course || !className) throw new BadRequestException('course and class are required');

      const subject = await this.prisma.subject.findFirst({ where: { name: { contains: course } } });
      if (!subject) throw new BadRequestException(`Subject "${course}" not found`);
      resolvedSubjectId = subject.id;

      const classRoom = await this.prisma.classRoom.findFirst({ where: { name: className } });
      if (!classRoom) throw new BadRequestException(`Class "${className}" not found`);

      let sessionId: bigint | undefined;
      let termId: bigint | undefined;
      if (body.session) {
        const s = await this.prisma.academicSession.findFirst({ where: { name: body.session } });
        if (s) sessionId = s.id;
      }
      if (body.term) {
        const t = await this.prisma.academicTerm.findFirst({ where: { name: body.term as any } });
        if (t) termId = t.id;
      }

      let test = await this.prisma.cbtTest.findFirst({
        where: { subjectId: subject.id, classRoomId: classRoom.id, sessionId: sessionId ?? null, termId: termId ?? null },
      });
      if (!test) {
        test = await this.prisma.cbtTest.create({
          data: { 
            title: `${course} — ${className}`, 
            subjectId: subject.id, 
            classRoomId: classRoom.id, 
            sessionId, 
            termId,
            durationMin: body.duration ? parseInt(body.duration, 10) : 30,
          },
        });
      } else if (body.duration) {
        // If the test already exists and duration is provided, update it
        test = await this.prisma.cbtTest.update({
          where: { id: test.id },
          data: { durationMin: parseInt(body.duration, 10) },
        });
      }
      testId = test.id;
    }

    // Deduplication: skip if this exact question text already exists in the test for this staff
    const existing = await this.prisma.cbtQuestion.findFirst({
      where: { testId, staffId: staff?.id, question: body.question },
    });
    if (existing) {
      return this.ok({ id: existing.id.toString() }, 'Question already exists');
    }

    const question = await this.prisma.cbtQuestion.create({
      data: {
        testId,
        staffId: staff?.id,
        subjectId: resolvedSubjectId,
        question: body.question,
        optionA: body.optionA,
        optionB: body.optionB,
        optionC: body.optionC,
        optionD: body.optionD,
        answer: body.answer,
        sectionLabel: body.sectionLabel || null,
        sectionOrder: parseInt(String(body.sectionOrder ?? 0), 10) || 0,
      },
    });
    return this.ok({ id: question.id.toString() }, 'Question created successfully');
  }

  async getQuestions(user: any | null, className: string, subjectName: string, sessionName?: string, termName?: string) {
    // Resolve the staff record so we can filter by the logged-in staff's own questions.
    // When called from the admin endpoint no staff filter is applied, but schoolId still is.
    const isAdmin = user?.role === 'admin' || user?.isAdmin;
    const schoolId = user?.schoolId ? BigInt(user.schoolId) : undefined;
    const staffUserId = (user && !isAdmin) ? BigInt(user.authUserId ?? user.userId ?? user.id) : null;
    const staff = staffUserId
      ? await this.prisma.staff.findFirst({ where: { userId: staffUserId } })
      : null;

    const where: any = {};
    if (schoolId) where.classRoom = { ...(className ? { name: className } : {}), schoolId };
    else if (className) where.classRoom = { name: className };
    if (subjectName) where.subject = { name: subjectName };

    // Only filter by session/term if columns exist (after migration)
    let sessionId: bigint | undefined;
    let termId: bigint | undefined;
    try {
      if (sessionName) {
        const session = await this.prisma.academicSession.findFirst({ where: { name: sessionName } });
        if (session) { sessionId = session.id; where.sessionId = session.id; }
      }
      if (termName) {
        const term = await this.prisma.academicTerm.findFirst({ where: { name: termName as any } });
        if (term) { termId = term.id; where.termId = term.id; }
      }
    } catch { /* columns not yet migrated, skip */ }

    let tests: any[];
    try {
      tests = await this.prisma.cbtTest.findMany({
        where: Object.keys(where).length ? where : undefined,
        include: { classRoom: true, subject: true },
      });
    } catch {
      // Fallback without session/term filter if columns missing
      const fallbackWhere: any = {};
      if (className) fallbackWhere.classRoom = { name: className };
      if (subjectName) fallbackWhere.subject = { name: subjectName };
      tests = await this.prisma.cbtTest.findMany({
        where: Object.keys(fallbackWhere).length ? fallbackWhere : undefined,
        include: { classRoom: true, subject: true },
      });
    }

    if (!tests.length) return this.ok([]);

    const questions = await this.prisma.cbtQuestion.findMany({
      where: {
        testId: { in: tests.map((t: any) => t.id) },
        ...(staff ? { staffId: staff.id } : {}),
      },
      include: {
        staff: { include: { user: { select: { firstName: true, lastName: true } } } },
      },
      orderBy: [{ sectionOrder: 'asc' }, { id: 'asc' }],
    });

    const testMap = new Map(tests.map((t: any) => [t.id.toString(), t]));
    return this.ok(questions.map(q => ({
      id: q.id.toString(),
      question: q.question,
      optionA: q.optionA,
      optionB: q.optionB,
      optionC: q.optionC,
      optionD: q.optionD,
      answer: q.answer,
      sectionLabel: q.sectionLabel ?? null,
      sectionOrder: q.sectionOrder,
      createdAt: q.createdAt,
      class: testMap.get(q.testId.toString())?.classRoom?.name,
      course: testMap.get(q.testId.toString())?.subject?.name,
      testId: q.testId.toString(),
      uploadedBy: q.staff?.user
        ? `${q.staff.user.firstName} ${q.staff.user.lastName}`.trim()
        : 'Unknown',
    })));
  }

  /** Admin-only: returns a summary of all CbtTests with question count, uploader names and schedule */
  async adminGetTests(user: any, q: any) {
    const schoolId = user?.schoolId ? BigInt(user.schoolId) : undefined;

    const where: any = {};
    if (schoolId) where.classRoom = { ...(q.class ? { name: q.class } : {}), schoolId };
    else if (q.class) where.classRoom = { name: q.class };
    if (q.course) where.subject = { name: { contains: q.course } };

    const tests = await this.prisma.cbtTest.findMany({
      where: Object.keys(where).length ? where : undefined,
      include: {
        classRoom: true,
        subject: true,
        session: true,
        term: true,
        _count: { select: { questions: true } },
        questions: {
          distinct: ['staffId'],
          select: {
            staff: {
              include: { user: { select: { firstName: true, lastName: true } } },
            },
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return this.ok(tests.map(t => ({
      id: t.id.toString(),
      title: t.title,
      class: t.classRoom?.name ?? '—',
      course: t.subject?.name ?? '—',
      session: t.session?.name ?? '—',
      term: (t.term?.name ?? '—'),
      duration: t.durationMin,
      questionCount: t._count.questions,
      startTime: t.startTime ?? null,
      endTime: t.endTime ?? null,
      createdAt: t.createdAt,
      uploaders: t.questions
        .map(q => ({
          name: q.staff?.user
            ? `${q.staff.user.firstName} ${q.staff.user.lastName}`.trim()
            : 'Unknown',
          uploadedAt: q.createdAt,
        })),
    })));
  }

  async updateQuestion(id: string, body: any) {
    await this.prisma.cbtQuestion.update({
      where: { id: BigInt(id) },
      data: {
        question: body.question,
        optionA: body.optionA,
        optionB: body.optionB,
        optionC: body.optionC,
        optionD: body.optionD,
        answer: body.answer,
        sectionLabel: body.sectionLabel !== undefined ? (body.sectionLabel || null) : undefined,
        sectionOrder: body.sectionOrder !== undefined ? (parseInt(String(body.sectionOrder), 10) || 0) : undefined,
      },
    });
    return this.ok(null, 'Question updated successfully');
  }

  async deleteResult(id: string) {
    await this.prisma.cbtResult.delete({ where: { id: BigInt(id) } });
    return this.ok(null, 'Result deleted successfully');
  }

  async manualSaveResults(user: any, body: any) {
    const { class: className, course, session, term, results } = body;
    if (!className || !course || !session || !term || !Array.isArray(results) || !results.length) {
      throw new BadRequestException('class, course, session, term and results[] are required');
    }

    const staffUserId = BigInt(user.authUserId ?? user.userId ?? user.id);
    const staff = await this.prisma.staff.findFirst({ where: { userId: staffUserId } });
    const schoolId = user?.schoolId ? BigInt(user.schoolId) : undefined;

    const subject = await this.prisma.subject.findFirst({ where: { name: course } });
    if (!subject) throw new BadRequestException(`Subject "${course}" not found`);

    const classRoom = await this.prisma.classRoom.findFirst({
      where: { name: className, ...(schoolId ? { schoolId } : {}) },
    });
    if (!classRoom) throw new BadRequestException(`Class "${className}" not found`);

    // Resolve or create the CbtTest for this class/subject/session/term combo
    let sessionId: bigint | undefined;
    let termId: bigint | undefined;
    const sessionEntity = await this.prisma.academicSession.findFirst({ where: { name: session } });
    if (sessionEntity) sessionId = sessionEntity.id;
    const termEntity = sessionId
      ? await this.prisma.academicTerm.findFirst({ where: { name: term as any, sessionId } })
      : null;
    if (termEntity) termId = termEntity.id;

    let test = await this.prisma.cbtTest.findFirst({
      where: {
        subjectId: subject.id,
        classRoomId: classRoom.id,
        sessionId: sessionId ?? null,
        termId: termId ?? null,
      },
    });
    if (!test) {
      test = await this.prisma.cbtTest.create({
        data: {
          title: `${course} — ${className}`,
          subjectId: subject.id,
          classRoomId: classRoom.id,
          sessionId,
          termId,
          durationMin: 0,
        },
      });
    }

    let saved = 0;
    let skipped = 0;
    for (const r of results) {
      if (!r.studentUniqueId) { skipped++; continue; }

      const studentUser = await this.prisma.user.findFirst({
        where: { uniqueId: r.studentUniqueId, ...(schoolId ? { schoolId } : {}) },
        include: { student: true },
      });
      if (!studentUser?.student) { skipped++; continue; }

      const totalQuestions = Number(r.totalQuestions) || 0;
      const score = Math.max(0, Math.min(Number(r.score) || 0, totalQuestions || Number(r.score) || 0));
      const percentage = totalQuestions > 0 ? (score / totalQuestions) * 100 : Number(r.score) || 0;

      await this.prisma.cbtResult.upsert({
        where: { testId_studentId: { testId: test.id, studentId: studentUser.student.id } },
        create: { testId: test.id, studentId: studentUser.student.id, score, percentage },
        update: { score, percentage },
      });
      saved++;
    }

    return this.ok({ saved, skipped }, `Saved ${saved} result${saved !== 1 ? 's' : ''}${skipped ? `, ${skipped} skipped` : ''}`);
  }

  async bulkDeleteQuestions(ids: string | string[]) {
    const idArray = Array.isArray(ids) ? ids : (ids || '').split(',').map(id => id.trim()).filter(Boolean);
    if (!idArray.length) throw new BadRequestException('No IDs provided');
    const bigIds = idArray.map(id => BigInt(id));
    if (bigIds.length > 0) {
      await this.prisma.cbtAnswer.deleteMany({ where: { questionId: { in: bigIds } } });
    }
    const { count } = await this.prisma.cbtQuestion.deleteMany({ where: { id: { in: bigIds } } });
    return this.ok(null, `Deleted ${count} question${count !== 1 ? 's' : ''} successfully`);
  }

  async deleteQuestion(id: string) {
    const qId = BigInt(id);
    await this.prisma.cbtAnswer.deleteMany({ where: { questionId: qId } });
    await this.prisma.cbtQuestion.delete({ where: { id: qId } });
    return this.ok(null, 'Question deleted successfully');
  }

  async adminDeleteTest(id: string) {
    const testId = BigInt(id);

    // 1. Get all question IDs for this test
    const questions = await this.prisma.cbtQuestion.findMany({
      where: { testId },
      select: { id: true },
    });
    const questionIds = questions.map(q => q.id);

    // 2. Delete CbtAnswers referencing those questions (no cascade on schema)
    if (questionIds.length > 0) {
      await this.prisma.cbtAnswer.deleteMany({ where: { questionId: { in: questionIds } } });
    }

    // 3. Delete CbtResults referencing this test (no cascade on schema)
    await this.prisma.cbtResult.deleteMany({ where: { testId } });

    // 4. Delete the questions
    const { count } = await this.prisma.cbtQuestion.deleteMany({ where: { testId } });

    // 5. Delete the test itself
    await this.prisma.cbtTest.delete({ where: { id: testId } });

    return this.ok(null, `Deleted test and ${count} question${count !== 1 ? 's' : ''} successfully`);
  }

  async getExamResults(user: any, className?: string, subjectName?: string, sessionName?: string, termName?: string, teacherId?: string) {
    const schoolId = user?.schoolId ? BigInt(user.schoolId) : undefined;

    const classRoomWhere: any = {};
    if (schoolId) classRoomWhere.schoolId = schoolId;
    if (className) classRoomWhere.name = className;

    const subjectWhere: any = {};
    if (subjectName) subjectWhere.name = subjectName;

    const where: any = {};
    if (Object.keys(classRoomWhere).length) where.classRoom = classRoomWhere;
    if (Object.keys(subjectWhere).length) where.subject = subjectWhere;

    let sessionId: bigint | undefined;
    let termId: bigint | undefined;
    try {
      if (sessionName) {
        const session = await this.prisma.academicSession.findFirst({ where: { name: sessionName } });
        if (session) { sessionId = session.id; where.sessionId = session.id; }
      }
      if (termName) {
        const term = await this.prisma.academicTerm.findFirst({ where: { name: termName as any } });
        if (term) { termId = term.id; where.termId = term.id; }
      }
    } catch { /* columns not yet migrated */ }

    let resolvedTeacherStaffId: bigint | undefined;
    if (teacherId) {
      const parts = String(teacherId).split(' ').filter(Boolean);
      const staffWhere: any = { user: {} };
      if (parts[0]) staffWhere.user.firstName = { contains: parts[0] };
      if (parts.length > 1) staffWhere.user.lastName = { contains: parts.slice(1).join(' ') };
      const staff = await this.prisma.staff.findFirst({ where: staffWhere, select: { id: true } });
      if (staff) resolvedTeacherStaffId = staff.id;
    }

    let tests = await this.prisma.cbtTest.findMany({
      where: Object.keys(where).length ? where : undefined,
      select: {
        id: true,
        title: true,
        classRoom: { select: { name: true, classTeacher: { select: { user: { select: { firstName: true, lastName: true } } } } } },
        subject: { select: { name: true, teacher: { select: { user: { select: { firstName: true, lastName: true } } } } } },
        session: { select: { name: true } },
        term: { select: { name: true } },
      },
    });

    // If schoolId filter produced no results, retry without it so manually-created
    // tests (which may have been created in a different schoolId resolution path) are included.
    if (!tests.length && schoolId && !className) {
      const fallbackWhere: any = {};
      if (Object.keys(subjectWhere).length) fallbackWhere.subject = subjectWhere;
      if (sessionId) fallbackWhere.sessionId = sessionId;
      if (termId) fallbackWhere.termId = termId;
      tests = await this.prisma.cbtTest.findMany({
        where: Object.keys(fallbackWhere).length ? fallbackWhere : undefined,
        select: {
          id: true,
          title: true,
          classRoom: { select: { name: true, classTeacher: { select: { user: { select: { firstName: true, lastName: true } } } } } },
          subject: { select: { name: true, teacher: { select: { user: { select: { firstName: true, lastName: true } } } } } },
          session: { select: { name: true } },
          term: { select: { name: true } },
        },
      });
    }

    let filteredTests = tests;
    if (resolvedTeacherStaffId) {
      filteredTests = tests.filter(t => {
        const classTeacherId = (t.classRoom as any)?.classTeacher?.id ?? null;
        const subjectTeacherId = (t.subject as any)?.teacher?.id ?? null;
        return classTeacherId === resolvedTeacherStaffId || subjectTeacherId === resolvedTeacherStaffId;
      });
    }

    if (!filteredTests.length) return this.ok([]);

    const testIds = filteredTests.map(t => t.id);

    // Scope results to the school by filtering through student -> user -> schoolId
    const resultWhere: any = { testId: { in: testIds } };
    if (schoolId) {
      resultWhere.student = { user: { schoolId } };
    }

    const results = await this.prisma.cbtResult.findMany({
      where: resultWhere,
      select: {
        id: true,
        score: true,
        percentage: true,
        submittedAt: true,
        test: {
          select: {
            title: true,
            classRoom: { select: { name: true, classTeacher: { select: { user: { select: { firstName: true, lastName: true } } } } } },
            subject: { select: { name: true, teacher: { select: { user: { select: { firstName: true, lastName: true } } } } } },
            session: { select: { name: true } },
            term: { select: { name: true } },
          },
        },
        student: { select: { user: { select: { firstName: true, lastName: true, uniqueId: true } } } },
      },
      orderBy: { score: 'desc' },
    });

    return this.ok(results.map((r) => {
      const test = r.test;
      const classTeacher = (test as any)?.classRoom?.classTeacher?.user ? `${(test as any).classRoom.classTeacher.user.firstName} ${(test as any).classRoom.classTeacher.user.lastName}`.trim() : '';
      const subjectTeacher = (test as any)?.subject?.teacher?.user ? `${(test as any).subject.teacher.user.firstName} ${(test as any).subject.teacher.user.lastName}`.trim() : '';
      const teachers = [classTeacher, subjectTeacher].filter(Boolean);
      return {
        ...r,
        id: r.id.toString(),
        firstname: r.student.user.firstName,
        lastname: r.student.user.lastName,
        test_title: test.title,
        class: test.classRoom?.name ?? '—',
        subject: test.subject?.name ?? '—',
        session: test.session?.name ?? '—',
        term: test.term?.name ?? '—',
        teachers,
      };
    }));
  }

  /** Provider settings for question extraction. */
  private aiConfig() {
    // AI_API_KEY is the canonical key. GEMINI_API_KEY is a convenience alias
    // so the .env can name the key after the provider without breaking anything.
    const apiKey =
      process.env.AI_API_KEY ||
      process.env.GEMINI_API_KEY ||
      process.env.OPENAI_API_KEY ||
      '';
    const model = process.env.AI_MODEL || process.env.OPENAI_MODEL || 'gemini-3.5-flash-lite';
    const rawBase =
      process.env.AI_BASE_URL ||
      process.env.OPENAI_BASE_URL ||
      'https://generativelanguage.googleapis.com/v1beta/openai/';
    return {
      apiKey: isPlaceholder(apiKey) ? '' : apiKey,
      // Strip trailing slash — the openai SDK appends /chat/completions itself,
      // and a double-slash causes a 404 on the Gemini endpoint.
      baseURL: rawBase.replace(/\/+$/, ''),
      model,
      visionModel: process.env.AI_VISION_MODEL || model,
    };
  }

  /**
   * One call to the extraction model.
   *
   * Retries on 429 and 5xx. Free model tiers cap requests per minute, and a long
   * paper arrives as several calls, so being rate-limited part-way through is
   * normal — giving up there would fail an upload that was almost finished.
   */
  private async askExtractionModel(cfg: any, model: string, messages: any[]): Promise<any> {
    const OpenAI = require('openai');
    const Client = OpenAI.default ?? OpenAI;
    const client = new Client({ apiKey: cfg.apiKey, baseURL: cfg.baseURL });

    let status: number | undefined;
    let detail = 'unknown error';

    for (let attempt = 1; attempt <= EXTRACTION_ATTEMPTS; attempt++) {
      let waitMs = EXTRACTION_BACKOFF_MS * attempt;

      try {
        const res = await client.chat.completions.create({ model, temperature: 0, messages });
        const parsed = parseJsonBlock(res?.choices?.[0]?.message?.content ?? '');
        if (parsed) return parsed;

        status = undefined;
        detail = 'the reply contained no readable JSON';
      } catch (e: any) {
        status = e?.status ?? e?.response?.status;
        detail = e?.message ?? 'unknown error';
        const hinted = retryAfterMs(e);
        if (hinted) waitMs = hinted;
      }

      // A rejected key, a refused model or a malformed request will not improve
      // by waiting; anything else gets another go.
      const worthRetrying = status === undefined || status === 429 || status >= 500;
      if (!worthRetrying || attempt === EXTRACTION_ATTEMPTS) break;

      await delay(waitMs);
    }

    if (status === 401) {
      throw new BadRequestException(
        `The AI provider rejected the key (401) at ${cfg.baseURL}. Check AI_API_KEY.`,
      );
    }
    if (status === 403) {
      throw new BadRequestException(
        `The AI provider refused the request (403) at ${cfg.baseURL} for "${model}". ` +
        'That key is not allowed to use that model — check AI_API_KEY, AI_BASE_URL and AI_MODEL together.',
      );
    }
    if (status === 429) {
      throw new BadRequestException(
        `The AI provider is still rate-limiting this key (429) after ${EXTRACTION_ATTEMPTS} attempts on "${model}". ` +
        'Model ids ending in ":free" are capped per minute and per day — wait a minute and retry, ' +
        'or point AI_MODEL at a different model.',
      );
    }
    throw new BadRequestException(`Question extraction failed on "${model}": ${detail}`);
  }

  /**
   * Turns an uploaded exam paper into questions.
   *
   * This replaced a rules-based parser that only understood four option layouts,
   * silently defaulted a missing answer to "A", and dropped anything it could not
   * match without saying so — which is how a teacher could upload a paper and
   * quietly lose questions, or import a set of answers nobody ever wrote. It also
   * ran in the browser, where a PDF had no branch of its own and was handed to an
   * image OCR engine, so PDFs never worked at all.
   *
   * Text documents are read here; images go to a vision model, since there is no
   * text to read out of a photograph. A question the paper does not answer comes
   * back blank and is reported, never guessed.
   */
  async extractQuestions(file: Express.Multer.File) {
    if (!file?.buffer?.length) throw new BadRequestException('No file uploaded');

    const cfg = this.aiConfig();
    console.log('[extractQuestions] apiKey set:', !!cfg.apiKey, '| baseURL:', cfg.baseURL, '| model:', cfg.model);
    console.log('[extractQuestions] raw GEMINI_API_KEY:', (process.env.GEMINI_API_KEY ?? '').slice(0, 8) + '...');
    console.log('[extractQuestions] raw AI_API_KEY:', (process.env.AI_API_KEY ?? '').slice(0, 8) + '...');
    if (!cfg.apiKey) {
      throw new BadRequestException(
        'AI extraction is not set up yet. Add AI_API_KEY to the backend environment.',
      );
    }

    const questions: any[] = [];
    const tally = emptyTally();
    const isImage = Boolean(file.mimetype?.startsWith('image/'));

    if (isImage) {
      // A photographed or scanned paper: the model reads the page itself.
      const raw = await this.askExtractionModel(cfg, cfg.visionModel, [
        { role: 'system', content: QUESTION_EXTRACTION_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Extract every question from this exam paper image.' },
            {
              type: 'image_url',
              image_url: { url: `data:${file.mimetype};base64,${file.buffer.toString('base64')}` },
            },
          ],
        },
      ]);
      collectExtractedQuestions(raw, questions, tally);
    } else {
      if ((file.originalname ?? '').toLowerCase().endsWith('.doc')) {
        throw new BadRequestException('Legacy .doc files cannot be read — save the paper as .docx or PDF.');
      }

      const text = await readUploadedDocument(file);
      if (!text.trim()) {
        throw new BadRequestException(
          'No text could be read from that file. If the paper is a scan or a photo, upload it as an image instead.',
        );
      }

      // Long papers are split so nothing is lost past the model's input limit.
      // A heading that fell in the previous chunk is carried into the next one,
      // so its questions still arrive labelled.
      let carrySection = '';
      for (const chunk of splitForExtraction(text)) {
        const raw = await this.askExtractionModel(cfg, cfg.model, [
          { role: 'system', content: QUESTION_EXTRACTION_PROMPT },
          { role: 'user', content: carrySection ? continuationPrompt(carrySection, chunk) : chunk },
        ]);

        const before = questions.length;
        collectExtractedQuestions(raw, questions, tally);
        if (questions.length > before) {
          carrySection = questions[questions.length - 1].sectionLabel || carrySection;
        }
      }
    }

    if (!questions.length) {
      throw new BadRequestException(
        tally.theory
          ? `No multiple-choice questions were found — ${tally.theory} question${tally.theory === 1 ? '' : 's'} had no options.`
          : 'No questions could be identified in the file',
      );
    }

    assignSectionOrder(questions);

    const warnings: string[] = [];
    if (tally.theory) {
      warnings.push(
        `${tally.theory} question${tally.theory === 1 ? '' : 's'} had no options and ${tally.theory === 1 ? 'was' : 'were'} skipped — the question bank holds multiple-choice questions only.`,
      );
    }
    if (tally.noAnswer) {
      warnings.push(
        `${tally.noAnswer} question${tally.noAnswer === 1 ? '' : 's'} ${tally.noAnswer === 1 ? 'has' : 'have'} no answer marked in the paper. Set the answer in the table below, or ${tally.noAnswer === 1 ? 'it' : 'they'} will be skipped on import.`,
      );
    }
    if (tally.unreadable) {
      warnings.push(
        `${tally.unreadable} item${tally.unreadable === 1 ? '' : 's'} came back without readable question text and ${tally.unreadable === 1 ? 'was' : 'were'} skipped.`,
      );
    }

    return this.ok(
      { questions, warnings, model: isImage ? cfg.visionModel : cfg.model },
      `Extracted ${questions.length} question${questions.length === 1 ? '' : 's'}`,
    );
  }

  async bulkCreate(user: any, body: any) {
    const { data, course, class: className, session, term, duration } = body;
    if (!Array.isArray(data) || !data.length) throw new BadRequestException('Missing questions data');
    if (!course || !className) throw new BadRequestException('course and class are required');

    const staffUserId = BigInt(user.authUserId ?? user.userId ?? user.id);
    const staff = await this.prisma.staff.findFirst({ where: { userId: staffUserId } });

    // Resolve or create the test (same logic as createQuestion)
    const subject = await this.prisma.subject.findFirst({ where: { name: { contains: course } } });
    if (!subject) throw new BadRequestException(`Subject "${course}" not found`);
    const classRoom = await this.prisma.classRoom.findFirst({ where: { name: className } });
    if (!classRoom) throw new BadRequestException(`Class "${className}" not found`);

    let sessionId: bigint | undefined;
    let termId: bigint | undefined;
    if (session) { const s = await this.prisma.academicSession.findFirst({ where: { name: session } }); if (s) sessionId = s.id; }
    if (term)    { const t = await this.prisma.academicTerm.findFirst({ where: { name: term as any } }); if (t) termId = t.id; }

    let test = await this.prisma.cbtTest.findFirst({
      where: { subjectId: subject.id, classRoomId: classRoom.id, sessionId: sessionId ?? null, termId: termId ?? null },
    });
    if (!test) {
      test = await this.prisma.cbtTest.create({
        data: { title: `${course} — ${className}`, subjectId: subject.id, classRoomId: classRoom.id, sessionId, termId, durationMin: duration ? parseInt(duration, 10) : 30 },
      });
    } else if (duration) {
      test = await this.prisma.cbtTest.update({ where: { id: test.id }, data: { durationMin: parseInt(duration, 10) } });
    }

    // Bulk insert all questions in one transaction
    const rows = data
      .filter((item: any) => item.question && item.answer)
      .map((item: any) => ({
        testId: test!.id,
        staffId: staff?.id,
        subjectId: subject.id,
        question: item.question,
        optionA: item.option1 || '',
        optionB: item.option2 || '',
        optionC: item.option3 || null,
        optionD: item.option4 || null,
        answer: item.answer,
        sectionLabel: item.sectionLabel || null,
        sectionOrder: parseInt(String(item.sectionOrder ?? 0), 10) || 0,
      }));

    const { count } = await this.prisma.cbtQuestion.createMany({ data: rows, skipDuplicates: false });
    return this.ok({ count, testId: test.id.toString() }, `Successfully imported ${count} questions`);
  }

  async replaceOwnTestQuestions(user: any, testId: string, body: any) {
    const { data, duration } = body;
    if (!Array.isArray(data) || !data.length) throw new BadRequestException('Missing questions data');

    const staffUserId = BigInt(user.authUserId ?? user.userId ?? user.id);
    const staff = await this.prisma.staff.findFirst({ where: { userId: staffUserId } });
    if (!staff) throw new ForbiddenException('Staff profile was not found');

    const test = await this.prisma.cbtTest.findUnique({ where: { id: BigInt(testId) } });
    if (!test) throw new NotFoundException('Test not found');

    const ownQuestions = await this.prisma.cbtQuestion.findMany({
      where: { testId: test.id, staffId: staff.id },
      select: { id: true },
    });
    const ownQuestionIds = ownQuestions.map((question) => question.id);
    const submitted = ownQuestionIds.length ? await this.prisma.cbtAnswer.count({ where: { questionId: { in: ownQuestionIds } } }) : 0;
    if (submitted > 0) throw new BadRequestException('This test already has submitted answers and cannot be edited.');

    const rows = data
      .filter((item: any) => item.question && item.answer)
      .map((item: any) => ({
        testId: test.id,
        staffId: staff.id,
        subjectId: test.subjectId,
        question: item.question,
        optionA: item.option1 || '',
        optionB: item.option2 || '',
        optionC: item.option3 || null,
        optionD: item.option4 || null,
        answer: item.answer,
        sectionLabel: item.sectionLabel || null,
        sectionOrder: parseInt(String(item.sectionOrder ?? 0), 10) || 0,
      }));
    if (!rows.length) throw new BadRequestException('No complete questions to update');

    await this.prisma.$transaction(async (tx) => {
      if (ownQuestionIds.length) {
        await tx.cbtAnswer.deleteMany({ where: { questionId: { in: ownQuestionIds } } });
        await tx.cbtQuestion.deleteMany({ where: { id: { in: ownQuestionIds } } });
      }
      await tx.cbtQuestion.createMany({ data: rows });
      if (duration) await tx.cbtTest.update({ where: { id: test.id }, data: { durationMin: parseInt(duration, 10) || test.durationMin } });
    });
    return this.ok({ count: rows.length, testId: test.id.toString() }, `Updated ${rows.length} questions`);
  }



  // ─── Desktop App: Export test data ────────────────────────────────────────
  // Returns everything the desktop app needs to run a test offline:
  // the test metadata, all questions, and all students in that class.
  async exportTestForDesktop(id: string) {
    const test = await this.prisma.cbtTest.findUnique({
      where: { id: BigInt(id) },
      include: {
        subject: true,
        classRoom: true,
        session: true,
        term: true,
        questions: true,
      },
    });
    if (!test) throw new NotFoundException('Test not found');

    // Fetch all students enrolled in this class
    const students = await this.prisma.student.findMany({
      where: { classRoomId: test.classRoomId ?? undefined },
      include: {
        user: {
          select: {
            firstName: true,
            lastName: true,
          },
        },
      },
    });

    return this.ok({
      test: {
        id: test.id.toString(),
        schoolId: test.classRoom ? null : null,      // schoolId derived below via classRoom
        title: test.title,
        subjectName: test.subject?.name ?? '',
        className: test.classRoom?.name ?? '',
        durationMin: test.durationMin,
        startTime: test.startTime ?? null,
        endTime: test.endTime ?? null,
      },
      questions: test.questions.map(q => ({
        id: q.id.toString(),
        question: q.question,
        optionA: q.optionA,
        optionB: q.optionB,
        optionC: q.optionC ?? null,
        optionD: q.optionD ?? null,
        answer: q.answer,
        sectionLabel: q.sectionLabel ?? null,
        sectionOrder: q.sectionOrder,
      })),
      students: students.map(s => ({
        id: s.id.toString(),
        admissionNumber: s.studentNo ?? '',
        firstname: s.user.firstName,
        lastname: s.user.lastName,
        className: test.classRoom?.name ?? '',
      })),
    });
  }

  // ─── Admin: get exam results ──────────────────────────────────────────────
  async adminGetExamResults(user: any, className?: string, subjectName?: string, sessionName?: string, termName?: string, teacherId?: string) {
    return this.getExamResults(user, className, subjectName, sessionName, termName, teacherId);
  }

  // ─── Desktop App: Import results ──────────────────────────────────────────
  // Receives bulk results + answers from the desktop app after an offline exam.
  // Skips records that already exist (idempotent by testId+studentId / studentId+questionId).
  async importResultsFromDesktop(body: any) {
    try {
      return await this.importResultsFromDesktopInner(body);
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      // Keep the status a 500 for a genuine server fault, but carry the real
      // reason — a bare "Internal server error" gives the admin nothing to act on.
      console.error('[importResults] failed:', err);
      throw new HttpException(
        `Import failed: ${err?.message ?? 'unknown error'}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private async importResultsFromDesktopInner(body: any) {
    const { results, answers } = body ?? {};

    if (!Array.isArray(results) || !Array.isArray(answers)) {
      throw new BadRequestException('Invalid payload: results and answers must be arrays');
    }

    let answersInserted = 0;
    let resultsInserted = 0;
    let answersAlreadyPresent = 0;
    let resultsAlreadyPresent = 0;
    const errors: string[] = [];

    // Big imports are handled in batches: a single query with thousands of `OR`
    // branches or an unbatched createMany can exceed what MySQL/Prisma accept.
    const chunk = <T>(items: T[], size: number): T[][] => {
      const out: T[][] = [];
      for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
      return out;
    };

    // Ids come from the desktop's own database. A non-numeric one (e.g. an
    // admission number) previously reached BigInt() outside any try/catch and
    // turned the whole import into a 500. Parse defensively and skip bad rows.
    const toId = (value: any): bigint | null => {
      if (value === null || value === undefined || value === '') return null;
      const text = String(value).trim();
      if (!/^\d+$/.test(text)) return null;
      return BigInt(text);
    };

    if (answers.length) {
      const parsed: { studentId: bigint; questionId: bigint; selected: string }[] = [];
      for (const a of answers) {
        const studentId = toId(a?.studentId);
        const questionId = toId(a?.questionId);
        const selected = typeof a?.selectedAnswer === 'string' ? a.selectedAnswer.trim() : '';
        if (!studentId || !questionId) {
          errors.push('Skipped answer: invalid studentId or questionId');
          continue;
        }
        if (!selected) {
          errors.push(`Skipped answer student=${studentId} question=${questionId}: no selected answer`);
          continue;
        }
        parsed.push({ studentId, questionId, selected });
      }

      // One row per (student, question) — @@unique([studentId, questionId])
      const seen = new Set<string>();
      const unique = parsed.filter(a => {
        const key = `${a.studentId}:${a.questionId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      // Answers whose student or question is not on the server can never insert
      // (foreign keys). Check up front so one missing question cannot 500 the
      // entire batch via createMany.
      const questionIds = new Set<string>();
      for (const part of chunk([...new Set(unique.map(a => a.questionId))], 500)) {
        const rows = await this.prisma.cbtQuestion.findMany({ where: { id: { in: part } }, select: { id: true } });
        for (const r of rows) questionIds.add(r.id.toString());
      }
      const studentIds = new Set<string>();
      for (const part of chunk([...new Set(unique.map(a => a.studentId))], 500)) {
        const rows = await this.prisma.student.findMany({ where: { id: { in: part } }, select: { id: true } });
        for (const r of rows) studentIds.add(r.id.toString());
      }
      const validAnswers = unique.filter(a => {
        const okQuestion = questionIds.has(a.questionId.toString());
        const okStudent = studentIds.has(a.studentId.toString());
        if (!okQuestion) errors.push(`Skipped answer: question ${a.questionId} does not exist on the server`);
        if (!okStudent) errors.push(`Skipped answer: student ${a.studentId} does not exist on the server`);
        return okQuestion && okStudent;
      });

      if (validAnswers.length) {
        // `skipDuplicates` ignores rows already stored (MySQL INSERT IGNORE), so
        // there is no need for an existence lookup first — with tens of
        // thousands of answers those lookup queries were what made the request
        // slow enough to hit the proxy timeout.
        for (const part of chunk(validAnswers, 1000)) {
          try {
            const created = await this.prisma.cbtAnswer.createMany({
              data: part.map(a => ({
                studentId: a.studentId,
                questionId: a.questionId,
                selected: a.selected,
              })),
              skipDuplicates: true,
            });
            answersInserted += created.count;
            answersAlreadyPresent += part.length - created.count;
          } catch (err: any) {
            // Fall back to one-by-one so a single bad row cannot fail the batch.
            console.error('[importResults] answer batch failed:', err?.message ?? err);
            for (const a of part) {
              try {
                await this.prisma.cbtAnswer.create({
                  data: { studentId: a.studentId, questionId: a.questionId, selected: a.selected },
                });
                answersInserted++;
              } catch (e: any) {
                errors.push(`Skipped answer student=${a.studentId} question=${a.questionId}: ${e?.message ?? 'unknown error'}`);
              }
            }
          }
        }
      }
    }

    if (results.length) {
      const parsed: { testId: bigint; studentId: bigint; score: number; percentage: number; submittedAt: Date }[] = [];
      for (const r of results) {
        const testId = toId(r?.testId);
        const studentId = toId(r?.studentId);
        if (!testId || !studentId) {
          errors.push('Skipped result: invalid testId or studentId');
          continue;
        }
        const submitted = r?.submittedAt ? new Date(r.submittedAt) : new Date();
        parsed.push({
          testId,
          studentId,
          score: Number(r?.score ?? 0) || 0,
          percentage: Number(r?.percentage ?? 0) || 0,
          submittedAt: Number.isNaN(submitted.getTime()) ? new Date() : submitted,
        });
      }

      // One row per (test, student) — @@unique([testId, studentId])
      const seen = new Set<string>();
      const unique = parsed.filter(r => {
        const key = `${r.testId}:${r.studentId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      const testIds = new Set<string>();
      for (const part of chunk([...new Set(unique.map(r => r.testId))], 500)) {
        const rows = await this.prisma.cbtTest.findMany({ where: { id: { in: part } }, select: { id: true } });
        for (const r of rows) testIds.add(r.id.toString());
      }
      const studentIds = new Set<string>();
      for (const part of chunk([...new Set(unique.map(r => r.studentId))], 500)) {
        const rows = await this.prisma.student.findMany({ where: { id: { in: part } }, select: { id: true } });
        for (const r of rows) studentIds.add(r.id.toString());
      }
      const validResults = unique.filter(r => {
        const okTest = testIds.has(r.testId.toString());
        const okStudent = studentIds.has(r.studentId.toString());
        if (!okTest) errors.push(`Skipped result: test ${r.testId} does not exist on the server`);
        if (!okStudent) errors.push(`Skipped result: student ${r.studentId} does not exist on the server`);
        return okTest && okStudent;
      });

      if (validResults.length) {
        // Batched with skipDuplicates instead of one-by-one inserts + lookups.
        for (const part of chunk(validResults, 1000)) {
          try {
            const created = await this.prisma.cbtResult.createMany({
              data: part.map(r => ({
                testId:      r.testId,
                studentId:   r.studentId,
                score:       r.score,
                percentage:  r.percentage,
                submittedAt: r.submittedAt,
              })),
              skipDuplicates: true,
            });
            resultsInserted += created.count;
            resultsAlreadyPresent += part.length - created.count;
          } catch (err: any) {
            // Fall back to one-by-one so one refused row cannot fail the batch.
            console.error('[importResults] result batch failed:', err?.message ?? err);
            for (const r of part) {
              try {
                await this.prisma.cbtResult.create({
                  data: {
                    testId:      r.testId,
                    studentId:   r.studentId,
                    score:       r.score,
                    percentage:  r.percentage,
                    submittedAt: r.submittedAt,
                  },
                });
                resultsInserted++;
              } catch (e: any) {
                errors.push(`Skipped result testId=${r.testId} studentId=${r.studentId}: ${e?.message ?? 'unknown error'}`);
              }
            }
          }
        }
      }
    }

    if (errors.length) console.warn('[importResults] skipped rows:', errors.slice(0, 10));

    const insertedTotal = resultsInserted + answersInserted;
    const alreadyPresent = resultsAlreadyPresent + answersAlreadyPresent;
    const message = insertedTotal > 0
      ? `Imported ${resultsInserted} results and ${answersInserted} answers${errors.length ? ` (${errors.length} skipped)` : ''}`
      : alreadyPresent > 0
        // The rows are on the server already — importing is idempotent.
        ? `Nothing new to import — all ${resultsAlreadyPresent} results and ${answersAlreadyPresent} answers are already on the server`
        : `Imported 0 results and 0 answers${errors.length ? ` (${errors.length} skipped)` : ''}`;

    return this.ok(
      { resultsInserted, answersInserted, resultsAlreadyPresent, answersAlreadyPresent, errors },
      message,
    );
  }
}
