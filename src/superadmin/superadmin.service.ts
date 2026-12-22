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

  // ── Pricing tiers ──────────────────────────────────────────────────────────

  private serializePricingFeature(f: any) {
    return { id: f.id.toString(), name: f.name, sortOrder: f.sortOrder };
  }

  private serializePricingTier(t: any) {
    return {
      id: t.id.toString(),
      key: t.key,
      name: t.name,
      description: t.description ?? '',
      price: t.price,
      priceUnit: t.priceUnit ?? 'student',
      period: t.period ?? '',
      popular: t.popular,
      sortOrder: t.sortOrder,
      featureIds: (t.features ?? []).map((tf: any) => tf.featureId.toString()),
    };
  }

  async getPricing() {
    const [tiers, features] = await Promise.all([
      this.prisma.pricingTier.findMany({
        orderBy: { sortOrder: 'asc' },
        include: { features: true },
      }),
      this.prisma.pricingFeature.findMany({
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      }),
    ]);
    return this.ok({
      tiers: tiers.map(t => this.serializePricingTier(t)),
      features: features.map(f => this.serializePricingFeature(f)),
    });
  }

  async updatePricingTier(id: string, body: any) {
    let tierId: bigint;
    try { tierId = BigInt(id); } catch { throw new BadRequestException('Invalid tier id'); }
    const tier = await this.prisma.pricingTier.findUnique({ where: { id: tierId } });
    if (!tier) throw new NotFoundException('Pricing tier not found');

    const data: any = {};
    if (body?.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) throw new BadRequestException('Tier name is required');
      data.name = name.slice(0, 100);
    }
    if (body?.description !== undefined) {
      data.description = body.description === null ? null : (String(body.description).trim() || null);
    }
    if (body?.price !== undefined) {
      if (body.price === null || body.price === '') data.price = null;
      else {
        const n = Number(body.price);
        if (!Number.isFinite(n) || n < 0) throw new BadRequestException('Price must be a positive number');
        data.price = Math.round(n);
      }
    }
    if (body?.period !== undefined) {
      data.period = body.period === null ? null : (String(body.period).trim() || null);
    }
    if (body?.priceUnit !== undefined) {
      const unit = String(body.priceUnit).trim().toLowerCase();
      if (!['student', 'school'].includes(unit)) throw new BadRequestException('Invalid price unit');
      data.priceUnit = unit;
    }
    if (body?.popular !== undefined) data.popular = !!body.popular;

    let featureIds: bigint[] | null = null;
    if (Array.isArray(body?.featureIds)) {
      featureIds = body.featureIds.map((f: any) => {
        try { return BigInt(f); } catch { throw new BadRequestException('Invalid feature id'); }
      });
      const found = await this.prisma.pricingFeature.findMany({
        where: { id: { in: featureIds } },
        select: { id: true },
      });
      const valid = new Set(found.map(f => f.id.toString()));
      featureIds = featureIds.filter(f => valid.has(f.toString()));
    }

    await this.prisma.$transaction(async tx => {
      if (Object.keys(data).length) {
        await tx.pricingTier.update({ where: { id: tierId }, data });
      }
      if (featureIds) {
        await tx.pricingTierFeature.deleteMany({ where: { tierId } });
        if (featureIds.length) {
          await tx.pricingTierFeature.createMany({
            data: featureIds.map(featureId => ({ tierId, featureId })),
          });
        }
      }
    });

    return this.ok(null, `${data.name ?? tier.name} updated`);
  }

  async createPricingFeature(body: any) {
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name) throw new BadRequestException('Feature name is required');
    const existing = await this.prisma.pricingFeature.findUnique({ where: { name } });
    if (existing) throw new BadRequestException('That feature already exists');
    const last = await this.prisma.pricingFeature.findFirst({ orderBy: { sortOrder: 'desc' } });
    const feature = await this.prisma.pricingFeature.create({
      data: { name: name.slice(0, 160), sortOrder: (last?.sortOrder ?? 0) + 1 },
    });
    return this.ok(this.serializePricingFeature(feature), 'Feature added');
  }

  async deletePricingFeature(id: string) {
    let featureId: bigint;
    try { featureId = BigInt(id); } catch { throw new BadRequestException('Invalid feature id'); }
    const feature = await this.prisma.pricingFeature.findUnique({ where: { id: featureId } });
    if (!feature) throw new NotFoundException('Feature not found');
    await this.prisma.pricingFeature.delete({ where: { id: featureId } });
    return this.ok(null, `${feature.name} removed`);
  }
}
