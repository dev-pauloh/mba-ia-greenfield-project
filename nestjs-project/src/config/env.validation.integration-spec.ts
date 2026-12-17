import type { ValidationResult } from 'joi';
import { envValidationSchema } from './env.validation';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  S3_ENDPOINT: 'http://minio:9000',
  S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
  S3_ACCESS_KEY: 'access',
  S3_SECRET_KEY: 'secret',
  S3_BUCKET: 'bucket',
  REDIS_HOST: 'redis',
};

const validate = (
  env: Record<string, string>,
  omit: string[] = [],
): ValidationResult => {
  const merged: Record<string, string> = { ...requiredEnv, ...env };
  omit.forEach((key) => delete merged[key]);
  return envValidationSchema.validate(merged, {
    allowUnknown: true,
    abortEarly: false,
  });
};

const validatedValue = (env: Record<string, string> = {}) => {
  const { value, error } = validate(env) as {
    value: Record<string, unknown>;
    error?: Error;
  };
  expect(error).toBeUndefined();
  return value;
};

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const { value, error } = validate({}) as {
      value: Record<string, unknown>;
      error?: Error;
    };
    expect(error).toBeUndefined();
    expect(value.SWAGGER_ENABLED).toBe('false');
  });
});

describe('envValidationSchema — storage keys', () => {
  it.each([
    'S3_ENDPOINT',
    'S3_PUBLIC_ENDPOINT',
    'S3_ACCESS_KEY',
    'S3_SECRET_KEY',
    'S3_BUCKET',
  ])('should reject a missing %s and name it in the error', (key) => {
    const { error } = validate({}, [key]);
    expect(error).toBeDefined();
    expect(error!.message).toContain(key);
  });

  it('should apply the default S3_REGION', () => {
    expect(validatedValue().S3_REGION).toBe('us-east-1');
  });

  it('should reject an S3 endpoint that is not a URI', () => {
    const { error } = validate({ S3_ENDPOINT: 'not-a-uri' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('S3_ENDPOINT');
  });
});

describe('envValidationSchema — queue keys', () => {
  it('should reject a missing REDIS_HOST and name it in the error', () => {
    const { error } = validate({}, ['REDIS_HOST']);
    expect(error).toBeDefined();
    expect(error!.message).toContain('REDIS_HOST');
  });

  it('should apply defaults for the optional queue keys', () => {
    const value = validatedValue();
    expect(value.REDIS_PORT).toBe(6379);
    expect(value.QUEUE_PREFIX).toBe('streamtube');
    expect(value.QUEUE_BACKOFF_DELAY_MS).toBe(10000);
  });

  it('should accept a smaller backoff delay for the test environment', () => {
    expect(validatedValue({ QUEUE_BACKOFF_DELAY_MS: '100' })).toMatchObject({
      QUEUE_BACKOFF_DELAY_MS: 100,
    });
  });
});

describe('envValidationSchema — videos keys', () => {
  it('should apply the default part size (64 MiB), TTLs and MIME allowlist', () => {
    const value = validatedValue();
    expect(value.UPLOAD_PART_SIZE).toBe(67108864);
    expect(value.UPLOAD_PART_URL_TTL_SECONDS).toBe(86400);
    expect(value.STREAM_URL_TTL_SECONDS).toBe(14400);
    expect(value.DOWNLOAD_URL_TTL_SECONDS).toBe(300);
    expect(value.VIDEO_ALLOWED_MIME_TYPES).toBe(
      'video/mp4,video/quicktime,video/webm,video/x-matroska',
    );
  });

  it('should accept UPLOAD_PART_SIZE at the 5 MiB minimum', () => {
    expect(validatedValue({ UPLOAD_PART_SIZE: '5242880' })).toMatchObject({
      UPLOAD_PART_SIZE: 5242880,
    });
  });

  it('should reject UPLOAD_PART_SIZE below the 5 MiB minimum', () => {
    const { error } = validate({ UPLOAD_PART_SIZE: '5242879' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('UPLOAD_PART_SIZE');
  });
});
