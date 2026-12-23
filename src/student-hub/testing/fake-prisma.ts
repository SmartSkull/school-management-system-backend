import { randomUUID } from 'crypto';

type Row = Record<string, any>;

/**
 * Minimal in-memory stand-in for the Student Hub Prisma delegates used by
 * the auth/profile services and guard. No network database is touched.
 */
export class FakeStudentHubPrisma {
  users: Row[] = [];
  profiles: Row[] = [];
  sessions: Row[] = [];
  tokens: Row[] = [];
  private userSeq = 1;
  private profileSeq = 1;
  private tokenSeq = 1;

  private matches(row: Row, where: any = {}): boolean {
    return Object.entries(where).every(([key, expected]) => {
      if (expected && typeof expected === 'object' && !(expected instanceof Date) && 'gt' in expected) {
        return row[key] > expected.gt;
      }
      return row[key] === expected;
    });
  }

  studentHubUser = {
    findUnique: async ({ where, include }: any) => {
      const user = this.users.find(u => this.matches(u, where));
      if (!user) return null;
      return include?.profile
        ? { ...user, profile: this.profiles.find(p => p.userId === user.id) ?? null }
        : user;
    },
    create: async ({ data }: any) => {
      const { profile, ...rest } = data;
      const now = new Date();
      const user: Row = {
        id: BigInt(this.userSeq++),
        status: 'PENDING',
        emailVerifiedAt: null,
        lastLoginAt: null,
        createdAt: now,
        updatedAt: now,
        ...rest,
      };
      this.users.push(user);
      if (profile?.create) {
        this.profiles.push({
          id: BigInt(this.profileSeq++),
          userId: user.id,
          schoolName: null,
          classLevel: null,
          state: null,
          createdAt: now,
          updatedAt: now,
          ...profile.create,
        });
      }
      return user;
    },
    update: async ({ where, data }: any) => {
      const user = this.users.find(u => this.matches(u, where));
      if (!user) throw new Error('StudentHubUser not found');
      Object.assign(user, data, { updatedAt: new Date() });
      return user;
    },
  };

  studentHubProfile = {
    findUnique: async ({ where }: any) => this.profiles.find(p => this.matches(p, where)) ?? null,
    update: async ({ where, data }: any) => {
      const profile = this.profiles.find(p => this.matches(p, where));
      if (!profile) throw new Error('StudentHubProfile not found');
      Object.assign(profile, data, { updatedAt: new Date() });
      return profile;
    },
  };

  studentHubSession = {
    create: async ({ data }: any) => {
      const row: Row = {
        id: data.id ?? randomUUID(),
        revokedAt: null,
        userAgent: null,
        ipAddress: null,
        createdAt: new Date(),
        ...data,
      };
      this.sessions.push(row);
      return row;
    },
    findFirst: async ({ where }: any) => this.sessions.find(s => this.matches(s, where)) ?? null,
    findUnique: async ({ where }: any) => this.sessions.find(s => this.matches(s, where)) ?? null,
    update: async ({ where, data }: any) => {
      const session = this.sessions.find(s => this.matches(s, where));
      if (!session) throw new Error('StudentHubSession not found');
      Object.assign(session, data);
      return session;
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const session of this.sessions) {
        if (this.matches(session, where)) {
          Object.assign(session, data);
          count++;
        }
      }
      return { count };
    },
  };

  studentHubActionToken = {
    create: async ({ data }: any) => {
      const row: Row = {
        id: BigInt(this.tokenSeq++),
        usedAt: null,
        createdAt: new Date(),
        ...data,
      };
      this.tokens.push(row);
      return row;
    },
    findFirst: async ({ where, orderBy }: any) => {
      const rows = this.tokens.filter(t => this.matches(t, where));
      if (orderBy?.createdAt === 'desc') {
        rows.sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime());
      }
      return rows[0] ?? null;
    },
    update: async ({ where, data }: any) => {
      const token = this.tokens.find(t => this.matches(t, where));
      if (!token) throw new Error('StudentHubActionToken not found');
      Object.assign(token, data);
      return token;
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const token of this.tokens) {
        if (this.matches(token, where)) {
          Object.assign(token, data);
          count++;
        }
      }
      return { count };
    },
  };

  $transaction = async (ops: any[]) => Promise.all(ops);
}
