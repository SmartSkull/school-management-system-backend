import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

/**
 * Small in-memory sliding-window limiter for Student Hub auth endpoints.
 * One backend process only — sufficient for this single-instance deployment.
 */
@Injectable()
export class StudentHubRateLimitService {
  private readonly hits = new Map<string, number[]>();

  consume(key: string, limit: number, windowMs: number): void {
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter(t => now - t < windowMs);
    if (recent.length >= limit) {
      const retryAfterMs = windowMs - (now - recent[0]);
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many attempts. Please wait a few minutes and try again.',
          error: 'Too Many Requests',
          retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    recent.push(now);
    this.hits.set(key, recent);
  }
}
