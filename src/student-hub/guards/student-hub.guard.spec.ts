process.env.STUDENT_JWT_SECRET = 'test_student_hub_secret';

import { JwtService } from '@nestjs/jwt';
import { UnauthorizedException } from '@nestjs/common';
import { StudentHubGuard } from './student-hub.guard';
import { FakeStudentHubPrisma } from '../testing/fake-prisma';
import { STUDENT_HUB_AUDIENCE, studentHubSecret } from '../student-hub.constants';

describe('StudentHubGuard', () => {
  let prisma: FakeStudentHubPrisma;
  let jwt: JwtService;
  let guard: StudentHubGuard;

  beforeEach(() => {
    prisma = new FakeStudentHubPrisma();
    jwt = new JwtService({ secret: studentHubSecret() });
    guard = new StudentHubGuard(jwt, prisma as any);
  });

  function contextWith(req: any) {
    return { switchToHttp: () => ({ getRequest: () => req }) } as any;
  }

  async function seedSession(status: 'PENDING' | 'ACTIVE' = 'ACTIVE') {
    const user = await prisma.studentHubUser.create({
      data: {
        email: 'ada@example.com',
        passwordHash: 'x',
        profile: {
          create: { firstName: 'Ada', lastName: 'Obi', classLevel: 'SS3', state: 'Lagos', schoolName: 'Bright' },
        },
      },
    });
    if (status === 'ACTIVE') {
      await prisma.studentHubUser.update({ where: { id: user.id }, data: { status: 'ACTIVE' } });
    }
    const session = await prisma.studentHubSession.create({
      data: { userId: user.id, refreshTokenHash: 'hash', expiresAt: new Date(Date.now() + 86_400_000) },
    });
    return { user, session };
  }

  async function hubToken(userId: bigint, sessionId: string, role = 'STUDENT') {
    return jwt.signAsync(
      { sub: userId.toString(), role, sessionId },
      { secret: studentHubSecret(), audience: STUDENT_HUB_AUDIENCE, expiresIn: '15m' },
    );
  }

  it('accepts a valid hub token and attaches the student to the request', async () => {
    const { user, session } = await seedSession();
    const token = await hubToken(user.id, session.id);
    const req: any = { headers: { authorization: `Bearer ${token}` } };

    await expect(guard.canActivate(contextWith(req))).resolves.toBe(true);
    expect(req.user).toMatchObject({
      id: user.id.toString(),
      email: 'ada@example.com',
      role: 'STUDENT',
      profile: { firstName: 'Ada', lastName: 'Obi', classLevel: 'SS3', state: 'Lagos', schoolName: 'Bright' },
    });
  });

  it('rejects requests without a token', async () => {
    const req: any = { headers: {} };
    await expect(guard.canActivate(contextWith(req))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a school-portal token (different secret, no hub audience)', async () => {
    const schoolJwt = new JwtService({ secret: 'gka_jwt_secret_key_2024_secure_token' });
    const token = await schoolJwt.signAsync({ id: 'STU/001', role: 'student', email: 'ada@example.com' });
    const req: any = { headers: { authorization: `Bearer ${token}` } };
    await expect(guard.canActivate(contextWith(req))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token signed with the school secret even if it claims the hub audience', async () => {
    const schoolJwt = new JwtService({ secret: 'gka_jwt_secret_key_2024_secure_token' });
    const token = await schoolJwt.signAsync(
      { sub: '1', role: 'STUDENT', sessionId: 'x' },
      { audience: STUDENT_HUB_AUDIENCE },
    );
    const req: any = { headers: { authorization: `Bearer ${token}` } };
    await expect(guard.canActivate(contextWith(req))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a hub token with a school lowercase role', async () => {
    const { user, session } = await seedSession();
    const token = await hubToken(user.id, session.id, 'student');
    const req: any = { headers: { authorization: `Bearer ${token}` } };
    await expect(guard.canActivate(contextWith(req))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token whose session has been revoked', async () => {
    const { user, session } = await seedSession();
    const token = await hubToken(user.id, session.id);
    await prisma.studentHubSession.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    const req: any = { headers: { authorization: `Bearer ${token}` } };
    await expect(guard.canActivate(contextWith(req))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token whose session has expired', async () => {
    const { user, session } = await seedSession();
    const token = await hubToken(user.id, session.id);
    await prisma.studentHubSession.update({ where: { id: session.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const req: any = { headers: { authorization: `Bearer ${token}` } };
    await expect(guard.canActivate(contextWith(req))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token for a student that is not active', async () => {
    const { user, session } = await seedSession('PENDING');
    const token = await hubToken(user.id, session.id);
    const req: any = { headers: { authorization: `Bearer ${token}` } };
    await expect(guard.canActivate(contextWith(req))).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
