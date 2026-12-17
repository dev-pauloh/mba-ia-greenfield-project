/** Polls `read` until it returns a truthy value, or fails after `timeoutMs`. */
export async function waitFor<T>(
  read: () => Promise<T | undefined | null | false>,
  description: string,
  timeoutMs = 30000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
