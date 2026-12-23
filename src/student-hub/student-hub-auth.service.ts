import { createHash, createHmac, randomBytes, randomInt } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../database/prisma.service';
import { EmailService } from '../common/email.service';
import { StudentHubRateLimitService } from './student-hub-rate-limit.service';
import {
  STUDENT_HUB_ACCESS_TTL,
  STUDENT_HUB_AUDIENCE,
  STUDENT_HUB_CODE_TTL_MINUTES,
  STUDENT_HUB_REFRESH_DAYS,
  studentHubSecret,
} from './student-hub.constants';
import {
  ForgotPasswordDto,
  LoginDto,
  RefreshDto,
  RegisterDto,
  ResendVerificationDto,
  ResetPasswordDto,
  VerifyEmailDto,
} from './dto/auth.dto';

export interface StudentHubClientMeta {
  ip?: string;
  userAgent?: string;
}

type ActionKind = 'EMAIL_VERIFY' | 'PASSWORD_RESET';

@Injectable()
export class StudentHubAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly email: EmailService,
    private readonly limiter: StudentHubRateLimitService,
  ) {}

  private ok(data: any = null, message = 'Success') {
    return { success: true, data, message };
  }

  private normalizeEmail(email: string) {
    return email.trim().toLowerCase();
  }

  private sha256(value: string) {
    return createHash('sha256').update(value).digest('hex');
  }

  private hashCode(userId: bigint, kind: ActionKind, code: string) {
    return createHmac('sha256', studentHubSecret())
      .update(`${kind}:${userId.toString()}:${code}`)
      .digest('hex');
  }

  private serializeUser(user: any) {
    const p = user.profile ?? {};
    return {
      id: user.id.toString(),
      email: user.email,
      firstName: p.firstName ?? '',
      lastName: p.lastName ?? '',
      schoolName: p.schoolName ?? '',
      classLevel: p.classLevel ?? '',
      state: p.state ?? '',
    };
  }

  private async issueActionCode(userId: bigint, kind: ActionKind) {
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const now = new Date();
    await this.prisma.studentHubActionToken.updateMany({
      where: { userId, kind, usedAt: null },
      data: { usedAt: now },
    });
    await this.prisma.studentHubActionToken.create({
      data: {
        userId,
        kind,
        codeHash: this.hashCode(userId, kind, code),
        expiresAt: new Date(now.getTime() + STUDENT_HUB_CODE_TTL_MINUTES * 60_000),
      },
    });
    return code;
  }

  private async consumeActionCode(userId: bigint, kind: ActionKind, code: string) {
    const token = await this.prisma.studentHubActionToken.findFirst({
      where: { userId, kind, usedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!token || token.codeHash !== this.hashCode(userId, kind, code)) {
      throw new BadRequestException('Invalid or expired code');
    }
    await this.prisma.studentHubActionToken.update({
      where: { id: token.id },
      data: { usedAt: new Date() },
    });
  }

  private async createSessionAndTokens(user: any, meta: StudentHubClientMeta) {
    const refreshToken = randomBytes(48).toString('hex');
    const session = await this.prisma.studentHubSession.create({
      data: {
        userId: user.id,
        refreshTokenHash: this.sha256(refreshToken),
        expiresAt: new Date(Date.now() + STUDENT_HUB_REFRESH_DAYS * 24 * 60 * 60 * 1000),
        userAgent: meta.userAgent?.slice(0, 255) ?? null,
        ipAddress: meta.ip?.slice(0, 64) ?? null,
      },
    });
    const token = await this.jwt.signAsync(
      { sub: user.id.toString(), role: 'STUDENT', sessionId: session.id },
      {
        secret: studentHubSecret(),
        expiresIn: STUDENT_HUB_ACCESS_TTL,
        audience: STUDENT_HUB_AUDIENCE,
      },
    );
    return { token, refreshToken };
  }

  async register(dto: RegisterDto, meta: StudentHubClientMeta = {}) {
    this.limiter.consume(`register:${meta.ip ?? 'unknown'}`, 5, 60 * 60 * 1000);
    const email = this.normalizeEmail(dto.email);

    const existing = await this.prisma.studentHubUser.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException('An account with this email already exists. Try logging in instead.');
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);
    const firstName = dto.firstName.trim();
    const user = await this.prisma.studentHubUser.create({
      data: {
        email,
        passwordHash,
        profile: {
          create: {
            firstName,
            lastName: dto.lastName.trim(),
            schoolName: dto.schoolName?.trim() || null,
            classLevel: dto.classLevel,
            state: dto.state.trim(),
          },
        },
      },
    });

    const code = await this.issueActionCode(user.id, 'EMAIL_VERIFY');
    await this.email.sendStudentHubVerification(email, firstName, code);

    return this.ok(
      { studentId: user.id.toString(), emailVerificationRequired: true },
      'Account created — check your email for the verification code',
    );
  }

  async verifyEmail(dto: VerifyEmailDto, meta: StudentHubClientMeta = {}) {
    this.limiter.consume(`verify:${meta.ip ?? 'unknown'}`, 10, 15 * 60 * 1000);
    const email = this.normalizeEmail(dto.email);

    const user = await this.prisma.studentHubUser.findUnique({ where: { email } });
    if (!user) throw new BadRequestException('Invalid or expired code');
    if (user.emailVerifiedAt) return this.ok(null, 'Email already verified — you can log in');

    await this.consumeActionCode(user.id, 'EMAIL_VERIFY', dto.code);
    await this.prisma.studentHubUser.update({
      where: { id: user.id },
      data: { emailVerifiedAt: new Date(), status: 'ACTIVE' },
    });
    return this.ok(null, 'Email verified — you can now log in');
  }

  async resendVerification(dto: ResendVerificationDto, meta: StudentHubClientMeta = {}) {
    const email = this.normalizeEmail(dto.email);
    this.limiter.consume(`resend:${email}:${meta.ip ?? 'unknown'}`, 5, 60 * 60 * 1000);

    const user = await this.prisma.studentHubUser.findUnique({
      where: { email },
      include: { profile: true },
    });
    if (user && !user.emailVerifiedAt) {
      const code = await this.issueActionCode(user.id, 'EMAIL_VERIFY');
      await this.email.sendStudentHubVerification(email, user.profile?.firstName ?? 'there', code);
    }
    return this.ok(null, 'If that account needs verification, a new code has been sent');
  }

  async login(dto: LoginDto, meta: StudentHubClientMeta = {}) {
    const email = this.normalizeEmail(dto.email);
    this.limiter.consume(`login:${email}:${meta.ip ?? 'unknown'}`, 10, 15 * 60 * 1000);

    const user = await this.prisma.studentHubUser.findUnique({
      where: { email },
      include: { profile: true },
    });
    if (!user) throw new UnauthorizedException('Invalid email or password');

    const valid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!valid) throw new UnauthorizedException('Invalid email or password');

    if (user.status === 'PENDING' || !user.emailVerifiedAt) {
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Please verify your email before logging in',
      });
    }
    if (user.status !== 'ACTIVE') {
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        code: 'ACCOUNT_INACTIVE',
        message:
          user.status === 'SUSPENDED'
            ? 'Your account has been suspended'
            : 'Your account has been deactivated',
      });
    }

    const { token, refreshToken } = await this.createSessionAndTokens(user, meta);
    await this.prisma.studentHubUser.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    return this.ok(
      { token, refreshToken, user: this.serializeUser(user) },
      'Login successful',
    );
  }

  async refresh(dto: RefreshDto, meta: StudentHubClientMeta = {}) {
    const hash = this.sha256(dto.refreshToken);
    const session = await this.prisma.studentHubSession.findFirst({
      where: { refreshTokenHash: hash },
    });
    if (!session || session.revokedAt !== null || session.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Session expired — please log in again');
    }

    const user = await this.prisma.studentHubUser.findUnique({
      where: { id: session.userId },
      include: { profile: true },
    });
    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is not active');
    }

    await this.prisma.studentHubSession.update({
      where: { id: session.id },
      data: { revokedAt: new Date() },
    });
    const { token, refreshToken } = await this.createSessionAndTokens(user, meta);
    return this.ok(
      { token, refreshToken, user: this.serializeUser(user) },
      'Session refreshed',
    );
  }

  async logout(dto: RefreshDto) {
    const hash = this.sha256(dto.refreshToken);
    await this.prisma.studentHubSession.updateMany({
      where: { refreshTokenHash: hash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return this.ok(null, 'Logged out');
  }

  async forgotPassword(dto: ForgotPasswordDto, meta: StudentHubClientMeta = {}) {
    const email = this.normalizeEmail(dto.email);
    this.limiter.consume(`forgot:${email}:${meta.ip ?? 'unknown'}`, 5, 60 * 60 * 1000);

    const user = await this.prisma.studentHubUser.findUnique({
      where: { email },
      include: { profile: true },
    });
    if (user) {
      const code = await this.issueActionCode(user.id, 'PASSWORD_RESET');
      await this.email.sendStudentHubPasswordReset(email, user.profile?.firstName ?? 'there', code);
    }
    return this.ok(null, 'If that email is registered, a reset code has been sent');
  }

  async resetPassword(dto: ResetPasswordDto, meta: StudentHubClientMeta = {}) {
    const email = this.normalizeEmail(dto.email);
    this.limiter.consume(`reset:${email}:${meta.ip ?? 'unknown'}`, 10, 15 * 60 * 1000);

    const user = await this.prisma.studentHubUser.findUnique({ where: { email } });
    if (!user) throw new BadRequestException('Invalid or expired code');

    await this.consumeActionCode(user.id, 'PASSWORD_RESET', dto.code);
    const passwordHash = await bcrypt.hash(dto.password, 10);
    await this.prisma.$transaction([
      this.prisma.studentHubUser.update({ where: { id: user.id }, data: { passwordHash } }),
      this.prisma.studentHubSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    return this.ok(null, 'Password updated — you can now log in');
  }

  me(student: any) {
    return this.ok({
      id: String(student.id),
      email: student.email,
      profile: student.profile ?? null,
    });
  }
}
