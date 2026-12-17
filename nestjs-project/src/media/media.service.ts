import { execFile, type ExecFileException } from 'node:child_process';
import { Injectable } from '@nestjs/common';
import { NoVideoStreamError, TransientMediaError } from './media.errors';

/** Curated subset of what ffprobe reports; the raw output is never stored. */
export interface MediaMetadata {
  width: number | null;
  height: number | null;
  video_codec: string | null;
  container_format: string | null;
  bitrate: number | null;
}

export interface ProbeResult {
  /** Seconds, or `null` when the container does not declare one. */
  duration: number | null;
  metadata: MediaMetadata;
}

export const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;

/** The input is user-provided content: only allow the protocols a presigned URL needs. */
const PROTOCOL_WHITELIST = 'http,https,tcp,tls,crypto';
/** ffprobe/ffmpeg messages meaning the input holds no video to decode, however often it is read. */
const PERMANENT_FAILURE_MARKERS = [
  'Invalid data found when processing input',
  'does not contain any stream',
];
const THUMBNAIL_POSITION = 0.1;
const MAX_JPEG_BYTES = 32 * 1024 * 1024;
const MAX_PROBE_OUTPUT_BYTES = 8 * 1024 * 1024;

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
  disposition?: { attached_pic?: number };
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { format_name?: string; duration?: string; bit_rate?: string };
}

interface CommandOutput {
  stdout: Buffer;
  stderr: string;
}

/** Number from an ffprobe string field, `null` when absent or not finite. */
function toFiniteNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Where to grab the thumbnail: 10% into the video, which also keeps clips
 * shorter than 10 s inside their first second, away from black intro frames.
 */
function thumbnailPosition(duration: number): number {
  return Number.isFinite(duration) && duration > 0
    ? duration * THUMBNAIL_POSITION
    : 0;
}

/**
 * Reads media through ffprobe/ffmpeg. Inputs are URLs (a presigned GET), so the
 * file is never copied to local disk. Failures are `MediaError`s: permanent
 * ones (`NoVideoStreamError`) never succeed on retry, transient ones might.
 */
@Injectable()
export class MediaService {
  protected readonly commandTimeoutMs: number = DEFAULT_COMMAND_TIMEOUT_MS;

  async probe(url: string): Promise<ProbeResult> {
    const { stdout } = await this.run(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        PROTOCOL_WHITELIST,
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        url,
      ],
      MAX_PROBE_OUTPUT_BYTES,
    );

    let output: FfprobeOutput;
    try {
      output = JSON.parse(stdout.toString('utf8')) as FfprobeOutput;
    } catch {
      throw new TransientMediaError('ffprobe returned unreadable output');
    }

    // Cover art in an audio file is a "video" stream, but not a video.
    const video = output.streams?.find(
      (stream) =>
        stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1,
    );
    if (!video) throw new NoVideoStreamError('The file has no video stream');

    return {
      duration:
        toFiniteNumber(output.format?.duration) ??
        toFiniteNumber(video.duration),
      metadata: {
        width: video.width ?? null,
        height: video.height ?? null,
        video_codec: video.codec_name ?? null,
        container_format: output.format?.format_name ?? null,
        bitrate: toFiniteNumber(output.format?.bit_rate),
      },
    };
  }

  /** One JPEG frame taken 10% into the video; falls back to the first frame. */
  async captureThumbnail(url: string, duration: number): Promise<Buffer> {
    const position = thumbnailPosition(duration);

    let jpeg = await this.grabFrame(url, position);
    // A position past the last decodable frame yields no output at all.
    if (jpeg.length === 0 && position > 0) jpeg = await this.grabFrame(url, 0);
    if (jpeg.length === 0) {
      throw new NoVideoStreamError('The video has no decodable frame');
    }
    return jpeg;
  }

  private async grabFrame(url: string, seconds: number): Promise<Buffer> {
    const { stdout } = await this.run(
      'ffmpeg',
      [
        '-v',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        PROTOCOL_WHITELIST,
        '-ss',
        String(seconds),
        '-i',
        url,
        '-frames:v',
        '1',
        '-an',
        '-f',
        'image2',
        '-c:v',
        'mjpeg',
        '-q:v',
        '2',
        'pipe:1',
      ],
      MAX_JPEG_BYTES,
    );
    return stdout;
  }

  private run(
    command: 'ffprobe' | 'ffmpeg',
    args: string[],
    maxBuffer: number,
  ): Promise<CommandOutput> {
    return new Promise((resolve, reject) => {
      execFile(
        command,
        args,
        {
          encoding: 'buffer',
          timeout: this.commandTimeoutMs,
          maxBuffer,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolve({ stdout, stderr: stderr.toString('utf8') });
            return;
          }
          reject(this.toMediaError(command, error, stderr.toString('utf8')));
        },
      );
    });
  }

  private toMediaError(
    command: string,
    error: ExecFileException,
    stderr: string,
  ): Error {
    // The binary itself is missing or not executable: a deployment problem,
    // not a property of the input, so it is not classified.
    if (error.code === 'ENOENT' || error.code === 'EACCES') return error;

    if (error.killed) {
      return new TransientMediaError(
        `${command} timed out after ${this.commandTimeoutMs} ms`,
      );
    }

    const reason =
      stderr
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line.length > 0) ?? error.message;
    if (PERMANENT_FAILURE_MARKERS.some((marker) => stderr.includes(marker))) {
      return new NoVideoStreamError(`Not a readable video: ${reason}`);
    }
    return new TransientMediaError(`${command} failed: ${reason}`);
  }
}
