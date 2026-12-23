import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/user.decorator';
import { StudentHubAuthService, StudentHubClientMeta } from './student-hub-auth.service';
import { StudentHubGuard } from './guards/student-hub.guard';
import {
  ForgotPasswordDto,
  LoginDto,
  RefreshDto,
  RegisterDto,
  ResendVerificationDto,
  ResetPasswordDto,
  VerifyEmailDto,
} from './dto/auth.dto';

@Controller('v1/student-auth')
export class StudentHubAuthController {
  constructor(private readonly auth: StudentHubAuthService) {}

  private meta(req: any): StudentHubClientMeta {
    const forwarded = req.headers?.['x-forwarded-for'];
    const first = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '';
    return {
      ip: first || req.ip || undefined,
      userAgent: req.headers?.['user-agent'] || undefined,
    };
  }

  @Post('register')
  register(@Body() dto: RegisterDto, @Req() req: any) {
    return this.auth.register(dto, this.meta(req));
  }

  @Post('verify-email')
  @HttpCode(200)
  verifyEmail(@Body() dto: VerifyEmailDto, @Req() req: any) {
    return this.auth.verifyEmail(dto, this.meta(req));
  }

  @Post('resend-verification')
  @HttpCode(200)
  resendVerification(@Body() dto: ResendVerificationDto, @Req() req: any) {
    return this.auth.resendVerification(dto, this.meta(req));
  }

  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto, @Req() req: any) {
    return this.auth.login(dto, this.meta(req));
  }

  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() dto: RefreshDto, @Req() req: any) {
    return this.auth.refresh(dto, this.meta(req));
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Body() dto: RefreshDto) {
    return this.auth.logout(dto);
  }

  @Post('forgot-password')
  @HttpCode(200)
  forgotPassword(@Body() dto: ForgotPasswordDto, @Req() req: any) {
    return this.auth.forgotPassword(dto, this.meta(req));
  }

  @Post('reset-password')
  @HttpCode(200)
  resetPassword(@Body() dto: ResetPasswordDto, @Req() req: any) {
    return this.auth.resetPassword(dto, this.meta(req));
  }

  @Get('me')
  @UseGuards(StudentHubGuard)
  me(@CurrentUser() user: any) {
    return this.auth.me(user);
  }
}
