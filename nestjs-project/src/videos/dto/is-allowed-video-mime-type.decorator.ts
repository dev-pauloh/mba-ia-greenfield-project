import { registerDecorator, type ValidationOptions } from 'class-validator';
import videosConfig from '../../config/videos.config';

/**
 * Accepts only the MIME types in `videos.config` (`VIDEO_ALLOWED_MIME_TYPES`).
 * The allowlist is read when a request is validated, not when the class is
 * decorated, because the `.env` file is only loaded into `process.env` once
 * `ConfigModule` starts, after the DTO modules were imported.
 */
export function IsAllowedVideoMimeType(
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'isAllowedVideoMimeType',
      target: target.constructor,
      propertyName: propertyName as string,
      options: validationOptions,
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' &&
          videosConfig().allowedMimeTypes.includes(value),
        defaultMessage: () =>
          `content_type must be one of: ${videosConfig().allowedMimeTypes.join(', ')}`,
      },
    });
  };
}
