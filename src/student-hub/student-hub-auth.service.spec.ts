process.env.STUDENT_JWT_SECRET = 'test_student_hub_secret';

import { JwtService } from '@nestjs/jwt';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { StudentHubAuthService } from './student-hub-auth.service';
import { StudentHubRateLimitService } from './student-hub-rate-limit.service';
import { FakeStudentHubPrisma } from './testing/fake-prisma';
import { STUDENT_HUB_AUDIENCE, studentHubSecret } from './student-hub.constants';

const REGISTER = {
  firstName: 'Ada',
  lastName: 'Obi',
  email: 'Ada@Example.com',
  password: 'password123',
  classLevel: 'SS3',
  state: 'Lagos',
  schoolName: 'Bright College',
};

describe('StudentHubAuthService', () => {
  let prisma: FakeStudentHubPrisma;
  let email: { sendStudentHubVerification: jest.Mock; sendStudentHubPasswordReset: jest.Mock };
  let jwt: JwtService;
  let service: StudentHubAuthService;

  beforeEach(() => {
    prisma = new FakeStudentHubPrisma();
    email = { sendStudentHubVerification: jest.fn(), sendStudentHubPasswordReset: jest.fn() };
    jwt = new JwtService({ secret: studentHubSecret() });
    service = new StudentHubAuthService(
      prisma as any,
      jwt,
      email as any,
      new StudentHubRateLimitService(),
    );
  });

  async function registerAndVerify() {
    await service.register(REGISTER as any, { ip: '10.0.0.1' });
    const code = email.sendStudentHubVerification.mock.calls[0][2];
    await service.verifyEmail({ email: REGISTER.email, code }, { ip: '10.0.0.1' });
  }

  async function loginActive() {
    await registerAndVerify();
    return service.login({ email: REGISTER.email, password: REGISTER.password }, { ip: '10.0.0.1' });
  }

  it('registers a pending account with a hashed password and emails a code', async () => {
    const res = await service.register(REGISTER as any, { ip: '10.0.0.1' });
    expect(res.success).toBe(true);
    expect(res.data).toEqual({ studentId: '1', emailVerificationRequired: true });

    const user = prisma.users[0];
    expect(user.email).toBe('ada@example.com');
    expect(user.status).toBe('PENDING');
    expect(user.passwordHash).not.toBe(REGISTER.password);
    expect(await bcrypt.compare(REGISTER.password, user.passwordHash)).toBe(true);

    const profile = prisma.profiles[0];
    expect(profile).toMatchObject({ firstName: 'Ada', lastName: 'Obi', classLevel: 'SS3', state: 'Lagos' });

    expect(email.sendStudentHubVerification).toHaveBeenCalledTimes(1);
    expect(email.sendStudentHubVerification.mock.calls[0][2]).toMatch(/^\d{6}$/);
  });

  it('rejects registering the same email twice', async () => {
    await service.register(REGISTER as any, { ip: '10.0.0.1' });
    await expect(service.register(REGISTER as any, { ip: '10.0.0.1' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('verifies email with the right code and rejects wrong or reused codes', async () => {
    await service.register(REGISTER as any, { ip: '10.0.0.1' });
    const code = email.sendStudentHubVerification.mock.calls[0][2];

    const wrong = code === '000000' ? '111111' : '000000';
    await expect(
      service.verifyEmail({ email: REGISTER.email, code: wrong }, { ip: '10.0.0.1' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const res = await service.verifyEmail({ email: REGISTER.email, code }, { ip: '10.0.0.1' });
    expect(res.success).toBe(true);
    expect(prisma.users[0].status).toBe('ACTIVE');
    expect(prisma.users[0].emailVerifiedAt).toBeInstanceOf(Date);

    // already verified: returns success without consuming again
    await expect(
      service.verifyEmail({ email: REGISTER.email, code }, { ip: '10.0.0.1' }),
    ).resolves.toMatchObject({ success: true });
  });

  it('blocks login until the email is verified', async () => {
    await service.register(REGISTER as any, { ip: '10.0.0.1' });
    try {
      await service.login({ email: REGISTER.email, password: REGISTER.password }, { ip: '10.0.0.1' });
      throw new Error('expected login to fail');
    } catch (err) {
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as any).getResponse()).toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });
    }
  });

  it('rejects login with a wrong password', async () => {
    await registerAndVerify();
    await expect(
      service.login({ email: REGISTER.email, password: 'wrong-password' }, { ip: '10.0.0.1' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('logs in an active account and returns audience-scoped access and refresh tokens', async () => {
    const res = await loginActive();
    expect(res.success).toBe(true);
    expect(res.data.user).toMatchObject({
      email: REGISTER.email.toLowerCase(),
      firstName: 'Ada',
      lastName: 'Obi',
      classLevel: 'SS3',
      state: 'Lagos',
      schoolName: 'Bright College',
    });
    expect(res.data.refreshToken).toMatch(/^[a-f0-9]{96}$/);

    const payload = await jwt.verifyAsync(res.data.token, {
      secret: studentHubSecret(),
      audience: STUDENT_HUB_AUDIENCE,
    });
    expect(payload.sub).toBe('1');
    expect(payload.role).toBe('STUDENT');
    expect(payload.sessionId).toBeTruthy();
    expect(payload.aud).toBe(STUDENT_HUB_AUDIENCE);
  });

  it('rotates the refresh session and rejects the old refresh token', async () => {
    const first = await loginActive();
    const refreshed = await service.refresh({ refreshToken: first.data.refreshToken }, { ip: '10.0.0.1' });
    expect(refreshed.data.refreshToken).not.toBe(first.data.refreshToken);

    await expect(
      service.refresh({ refreshToken: first.data.refreshToken }, { ip: '10.0.0.1' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // the new one still works
    await expect(
      service.refresh({ refreshToken: refreshed.data.refreshToken }, { ip: '10.0.0.1' }),
    ).resolves.toMatchObject({ success: true });
  });

  it('revokes the session on logout', async () => {
    const first = await loginActive();
    await service.logout({ refreshToken: first.data.refreshToken });
    await expect(
      service.refresh({ refreshToken: first.data.refreshToken }, { ip: '10.0.0.1' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('resets the password with an emailed code and revokes existing sessions', async () => {
    const first = await loginActive();

    await service.forgotPassword({ email: REGISTER.email }, { ip: '10.0.0.1' });
    const resetCode = email.sendStudentHubPasswordReset.mock.calls[0][2];
    expect(resetCode).toMatch(/^\d{6}$/);

    await service.resetPassword(
      { email: REGISTER.email, code: resetCode, password: 'new-password-456' },
      { ip: '10.0.0.1' },
    );

    await expect(
      service.refresh({ refreshToken: first.data.refreshToken }, { ip: '10.0.0.1' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    await expect(
      service.login({ email: REGISTER.email, password: REGISTER.password }, { ip: '10.0.0.1' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    await expect(
      service.login({ email: REGISTER.email, password: 'new-password-456' }, { ip: '10.0.0.1' }),
    ).resolves.toMatchObject({ success: true });
  });

  it('resends a fresh verification code for a pending account', async () => {
    await service.register(REGISTER as any, { ip: '10.0.0.1' });
    await service.resendVerification({ email: REGISTER.email }, { ip: '10.0.0.1' });
    expect(email.sendStudentHubVerification).toHaveBeenCalledTimes(2);
    const newCode = email.sendStudentHubVerification.mock.calls[1][2];
    await expect(
      service.verifyEmail({ email: REGISTER.email, code: newCode }, { ip: '10.0.0.1' }),
    ).resolves.toMatchObject({ success: true });
  });

  it('throttles repeated failed login attempts', async () => {
    await registerAndVerify();
    let lastErr: any;
    for (let i = 0; i < 11; i++) {
      try {
        await service.login({ email: REGISTER.email, password: 'wrong-password' }, { ip: '10.0.0.1' });
      } catch (err) {
        lastErr = err;
      }
    }
    expect(lastErr).toBeInstanceOf(HttpException);
    expect(lastErr.getStatus()).toBe(429);
  });
});
