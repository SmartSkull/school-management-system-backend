export const STUDENT_HUB_AUDIENCE = 'smart-campus-student';

export const STUDENT_HUB_ACCESS_TTL = '15m';
export const STUDENT_HUB_REFRESH_DAYS = 30;
export const STUDENT_HUB_CODE_TTL_MINUTES = 15;

export const STUDENT_HUB_CLASS_LEVELS = ['SS1', 'SS2', 'SS3', 'JAMB', 'OTHER'] as const;

export function studentHubSecret(): string {
  const dedicated = (process.env.STUDENT_JWT_SECRET ?? '').trim();
  if (dedicated) return dedicated;
  const base = (process.env.JWT_SECRET ?? '').trim() || 'gka_jwt_secret_key_2024_secure_token';
  return `${base}_student`;
}
