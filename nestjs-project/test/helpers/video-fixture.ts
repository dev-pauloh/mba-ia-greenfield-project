import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** The smallest part the test environment uses (`UPLOAD_PART_SIZE`). */
export const TEST_PART_SIZE = 5 * 1024 * 1024;

export interface TestVideo {
  bytes: Buffer;
  width: number;
  height: number;
  /** Seconds. */
  duration: number;
}

/**
 * Generates a real H.264 MP4 with `ffmpeg -f lavfi`, in a temporary directory
 * that is removed afterwards, so no binary lives in the repository. The
 * constant 20 Mbit/s rate makes 3 s exceed one test part (5 MiB), so uploading
 * it takes at least two parts.
 */
export async function generateTestVideo(): Promise<TestVideo> {
  const width = 640;
  const height = 480;
  const duration = 3;
  const directory = await mkdtemp(join(tmpdir(), 'video-fixture-'));
  const path = join(directory, 'fixture.mp4');
  try {
    await execFileAsync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=duration=${duration}:size=${width}x${height}:rate=25`,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-b:v',
      '20M',
      '-minrate',
      '20M',
      '-maxrate',
      '20M',
      '-bufsize',
      '20M',
      '-x264-params',
      'nal-hrd=cbr',
      path,
    ]);
    const bytes = await readFile(path);
    if (bytes.length <= TEST_PART_SIZE) {
      throw new Error(
        `Fixture has ${bytes.length} bytes; it must exceed one ${TEST_PART_SIZE}-byte part`,
      );
    }
    return { bytes, width, height, duration };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
