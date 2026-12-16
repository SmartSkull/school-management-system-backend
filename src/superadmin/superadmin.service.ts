import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import * as bcrypt from 'bcryptjs';

@Injectable()
export class SuperAdminService {
  constructor(private prisma: PrismaService) {}

  private ok(data: any = null, message = 'Success') {
    return { success: true, data, message };
  }

  private serializeSchool(s: any) {
    return {
      id:            s.id.toString(),
      name:          s.name,
      slug:          s.slug,
      email:         s.email,
      contactEmail:  s.contactEmail,
      contactName:   s.contactName,
      telephone:     s.telephone,
      address:       s.address,
      city:          s.city,
      state:         s.state,
      country:       s.country,
      website:       s.website,
      logo:          s.logo,
      status:        s.status,
      primaryColor:  s.primaryColor,
      secondaryColor: s.secondaryColor,
      accentColor:   s.accentColor,
      slogan:        s.slogan,
      motto:         s.motto,
      description:   s.description,
      principal:     s.principal,
      createdAt:     s.createdAt,
      userCount:     s._count?.users ?? 0,
    };
  }

  async listSchools(q: { status?: string; search?: string }) {
    const where: any = {};
    if (q.status) where.status = q.status;
    if (q.search) {
      where.OR = [
        { name:  { contains: q.search } },
        { slug:  { contains: q.search } },
        { email: { contains: q.search } },
      ];
    }
    const schools = await this.prisma.school.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { users: true } } },
    });
    return this.ok(schools.map(s => this.serializeSchool(s)));
  }

  async getSchool(id: string) {
    const school = await this.prisma.school.findUnique({
      where: { id: BigInt(id) },
      include: { _count: { select: { users: true } } },
    });
    if (!school) throw new NotFoundException('School not found');
    return this.ok(this.serializeSchool(school));
  }

  async approveSchool(id: string) {
    const school = await this.prisma.school.findUnique({ where: { id: BigInt(id) } });
    if (!school) throw new NotFoundException('School not found');
    await this.prisma.school.update({ where: { id: BigInt(id) }, data: { status: 'ACTIVE' } });
    return this.ok(null, `${school.name} has been approved`);
  }

  async unapproveSchool(id: string) {
    const school = await this.prisma.school.findUnique({ where: { id: BigInt(id) } });
    if (!school) throw new NotFoundException('School not found');
    await this.prisma.school.update({ where: { id: BigInt(id) }, data: { status: 'PENDING' } });
    return this.ok(null, `${school.name} has been unapproved`);
  }

  async suspendSchool(id: string) {
    const school = await this.prisma.school.findUnique({ where: { id: BigInt(id) } });
    if (!school) throw new NotFoundException('School not found');
    await this.prisma.school.update({ where: { id: BigInt(id) }, data: { status: 'SUSPENDED' } });
    return this.ok(null, `${school.name} has been suspended`);
  }

  async updateSchool(id: string, data: any) {
    const allowed = [
      'name', 'slug', 'email', 'contactEmail', 'contactName', 'telephone',
      'alternatePhone', 'address', 'city', 'state', 'country', 'website',
      'primaryColor', 'secondaryColor', 'accentColor', 'slogan', 'motto',
      'description', 'principal',
    ];
    const update: any = {};
    allowed.forEach(k => { if (data[k] !== undefined) update[k] = data[k]; });
    if (!Object.keys(update).length) throw new BadRequestException('No valid fields to update');
    await this.prisma.school.update({ where: { id: BigInt(id) }, data: update });
    return this.ok(null, 'School updated');
  }

  async deleteSchool(id: string) {
    const school = await this.prisma.school.findUnique({
      where: { id: BigInt(id) },
      include: { _count: { select: { users: true } } },
    });
    if (!school) throw new NotFoundException('School not found');
    if ((school._count?.users ?? 0) > 0) {
      throw new BadRequestException(
        `Cannot delete — ${school.name} has ${school._count.users} user(s). Suspend it instead.`,
      );
    }
    await this.prisma.school.delete({ where: { id: BigInt(id) } });
    return this.ok(null, `${school.name} deleted`);
  }

  async resetAdminPassword(schoolId: string, newPassword: string) {
    if (!newPassword || newPassword.length < 6) throw new BadRequestException('Password must be at least 6 characters');
    const hashed = await bcrypt.hash(newPassword, 10);
    const result = await this.prisma.user.updateMany({
      where: { schoolId: BigInt(schoolId), role: 'ADMIN' },
      data: { password: hashed },
    });
    return this.ok({ updated: result.count }, `Reset password for ${result.count} admin(s)`);
  }

  async getStats() {
    const [total, active, pending, suspended] = await Promise.all([
      this.prisma.school.count(),
      this.prisma.school.count({ where: { status: 'ACTIVE' } }),
      this.prisma.school.count({ where: { status: 'PENDING' } }),
      this.prisma.school.count({ where: { status: 'SUSPENDED' } }),
    ]);
    const totalUsers = await this.prisma.user.count();
    return this.ok({ total, active, pending, suspended, totalUsers });
  }
}
