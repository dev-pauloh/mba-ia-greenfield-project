import { randomBytes } from 'node:crypto';

const PUBLIC_ID_BYTES = 8;
const PUBLIC_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

/** 8 random bytes in base64url: always 11 characters, no padding. */
export function generatePublicId(): string {
  return randomBytes(PUBLIC_ID_BYTES).toString('base64url');
}

export function isValidPublicId(value: unknown): value is string {
  return typeof value === 'string' && PUBLIC_ID_PATTERN.test(value);
}
