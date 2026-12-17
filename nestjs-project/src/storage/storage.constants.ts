/** S3 client for server-side calls, addressed by the Compose service name. */
export const INTERNAL_S3_CLIENT = Symbol('INTERNAL_S3_CLIENT');

/** S3 client used only to presign URLs handed to clients (public host). */
export const PUBLIC_S3_CLIENT = Symbol('PUBLIC_S3_CLIENT');
