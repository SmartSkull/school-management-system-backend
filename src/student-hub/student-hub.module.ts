import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { EmailService } from '../common/email.service';
import { StudentHubAuthController } from './student-hub-auth.controller';
import { StudentHubAuthService } from './student-hub-auth.service';
import { StudentHubProfileController } from './student-hub-profile.controller';
import { StudentHubProfileService } from './student-hub-profile.service';
import { StudentHubGuard } from './guards/student-hub.guard';
import { StudentHubRateLimitService } from './student-hub-rate-limit.service';
import { STUDENT_HUB_ACCESS_TTL, studentHubSecret } from './student-hub.constants';

@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: studentHubSecret(),
        signOptions: { expiresIn: STUDENT_HUB_ACCESS_TTL },
      }),
    }),
  ],
  controllers: [StudentHubAuthController, StudentHubProfileController],
  providers: [
    StudentHubAuthService,
    StudentHubProfileService,
    StudentHubGuard,
    StudentHubRateLimitService,
    EmailService,
  ],
})
export class StudentHubModule {}
