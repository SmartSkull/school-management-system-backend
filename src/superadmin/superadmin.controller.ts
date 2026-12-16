import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { SuperAdminGuard } from '../common/guards/auth.guard';
import { SuperAdminService } from './superadmin.service';

@Controller('superadmin')
@UseGuards(SuperAdminGuard)
export class SuperAdminController {
  constructor(private svc: SuperAdminService) {}

  @Get('stats')
  stats() { return this.svc.getStats(); }

  @Get('schools')
  listSchools(@Query() q: any) { return this.svc.listSchools(q); }

  @Get('schools/:id')
  getSchool(@Param('id') id: string) { return this.svc.getSchool(id); }

  @Post('schools/:id/approve')
  approve(@Param('id') id: string) { return this.svc.approveSchool(id); }

  @Post('schools/:id/unapprove')
  unapprove(@Param('id') id: string) { return this.svc.unapproveSchool(id); }

  @Post('schools/:id/suspend')
  suspend(@Param('id') id: string) { return this.svc.suspendSchool(id); }

  @Put('schools/:id')
  update(@Param('id') id: string, @Body() body: any) { return this.svc.updateSchool(id, body); }

  @Delete('schools/:id')
  delete(@Param('id') id: string) { return this.svc.deleteSchool(id); }

  @Post('schools/:id/reset-password')
  resetPassword(@Param('id') id: string, @Body('password') password: string) {
    return this.svc.resetAdminPassword(id, password);
  }
}
