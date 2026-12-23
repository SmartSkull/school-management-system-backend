import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../database/prisma.service';
import { STUDENT_HUB_AUDIENCE, studentHubSecret } from '../student-hub.constants';

export interface StudentHubRequestUser {
  id: string;
  email: string;
  role: 'STUDENT';
  profile: {
    firstName: string;
    lastName: string;
    schoolName: string | null;
    classLevel: string | null;
    state: string | null;
  } | null;
}

/**
 * Authorises Smart Campus Student Hub requests only.
 * Tokens must be signed with the student-hub secret and the
 * `smart-campus-student` audience — school-portal tokens are rejected.
 */
@Injectable()
export class StudentHubGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const token = this.extractToken(req);
    if (!token) throw new UnauthorizedException('No token provided');

    let payload: any;
    try {
      payload = await this.jwt.verifyAsync(token, {
        secret: studentHubSecret(),
        audience: STUDENT_HUB_AUDIENCE,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }

    if (payload?.role !== 'STUDENT' || !payload?.sub || !payload?.sessionId) {
      throw new UnauthorizedException('Invalid token');
    }

    let userId: bigint;
    try {
      userId = BigInt(payload.sub);
    } catch {
      throw new UnauthorizedException('Invalid token');
    }

    const session = await this.prisma.studentHubSession.findUnique({
      where: { id: String(payload.sessionId) },
    });
    if (
      !session ||
      session.userId !== userId ||
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= Date.now()
    ) {
      throw new UnauthorizedException('Session expired — please log in again');
    }

    const user = await this.prisma.studentHubUser.findUnique({
      where: { id: userId },
      include: { profile: true },
    });
    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is not active');
    }

    req.user = {
      id: user.id.toString(),
      email: user.email,
      role: 'STUDENT',
      profile: user.profile
        ? {
            firstName: user.profile.firstName,
            lastName: user.profile.lastName,
            schoolName: user.profile.schoolName,
            classLevel: user.profile.classLevel,
            state: user.profile.state,
          }
        : null,
    } satisfies StudentHubRequestUser;

    return true;
  }

  private extractToken(req: any): string | null {
    const auth = req.headers['authorization'] || req.headers['x-auth-token'];
    if (auth?.startsWith('Bearer ')) return auth.slice(7);
    return auth || null;
  }
}
