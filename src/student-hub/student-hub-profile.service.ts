import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { UpdateProfileDto } from './dto/auth.dto';

@Injectable()
export class StudentHubProfileService {
  constructor(private readonly prisma: PrismaService) {}

  private ok(data: any = null, message = 'Success') {
    return { success: true, data, message };
  }

  private serializeProfile(p: any) {
    return {
      firstName: p.firstName,
      lastName: p.lastName,
      schoolName: p.schoolName ?? '',
      classLevel: p.classLevel ?? '',
      state: p.state ?? '',
    };
  }

  async getProfile(student: any) {
    const profile = await this.prisma.studentHubProfile.findUnique({
      where: { userId: BigInt(student.id) },
    });
    return this.ok({
      id: String(student.id),
      email: student.email,
      profile: profile ? this.serializeProfile(profile) : null,
    });
  }

  async updateProfile(student: any, dto: UpdateProfileDto) {
    const userId = BigInt(student.id);
    const data: any = {};
    if (dto.firstName !== undefined) data.firstName = dto.firstName.trim();
    if (dto.lastName !== undefined) data.lastName = dto.lastName.trim();
    if (dto.schoolName !== undefined) data.schoolName = dto.schoolName.trim() || null;
    if (dto.classLevel !== undefined) data.classLevel = dto.classLevel;
    if (dto.state !== undefined) data.state = dto.state.trim();

    const profile = Object.keys(data).length
      ? await this.prisma.studentHubProfile.update({ where: { userId }, data })
      : await this.prisma.studentHubProfile.findUnique({ where: { userId } });

    if (!profile) {
      return this.ok(null, 'Profile not found');
    }
    return this.ok(this.serializeProfile(profile), 'Profile updated');
  }
}
