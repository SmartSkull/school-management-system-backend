import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/user.decorator';
import { StudentHubGuard } from './guards/student-hub.guard';
import { StudentHubProfileService } from './student-hub-profile.service';
import { UpdateProfileDto } from './dto/auth.dto';

@Controller('v1/student')
@UseGuards(StudentHubGuard)
export class StudentHubProfileController {
  constructor(private readonly profile: StudentHubProfileService) {}

  @Get('profile')
  getProfile(@CurrentUser() user: any) {
    return this.profile.getProfile(user);
  }

  @Patch('profile')
  updateProfile(@CurrentUser() user: any, @Body() dto: UpdateProfileDto) {
    return this.profile.updateProfile(user, dto);
  }
}
