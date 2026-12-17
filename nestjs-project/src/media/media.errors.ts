/** Base of every failure `MediaService` reports. */
export abstract class MediaError extends Error {
  /** `true` when retrying the same input can never succeed. */
  abstract readonly permanent: boolean;

  constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
  }
}

/** The input has no decodable video: not a video, or a corrupt one. Permanent. */
export class NoVideoStreamError extends MediaError {
  readonly permanent = true;
}

/**
 * Timeout, network or HTTP failure while reading the input, or any other
 * failure that a later attempt may not repeat. Worth retrying.
 */
export class TransientMediaError extends MediaError {
  readonly permanent = false;
}
