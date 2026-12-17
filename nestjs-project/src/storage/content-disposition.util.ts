const MAX_FALLBACK_LENGTH = 255;

function toAsciiFallback(filename: string): string {
  const fallback = filename
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    // Anything outside printable ASCII, plus the characters that would break
    // the quoted-string (`"`, `\`) or the header (`%`, `;`), becomes `_`.
    .replace(/[^\x20-\x7e]|["\\%;]/g, '_')
    .trim();
  return (fallback || 'download').slice(0, MAX_FALLBACK_LENGTH);
}

// RFC 5987 attr-char excludes `'`, `(`, `)` and `*`, which encodeURIComponent keeps.
function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Builds an attachment `Content-Disposition` value (RFC 6266 / RFC 5987):
 * an ASCII `filename` fallback plus the percent-encoded UTF-8 `filename*`.
 */
export function buildAttachmentContentDisposition(filename: string): string {
  return `attachment; filename="${toAsciiFallback(filename)}"; filename*=UTF-8''${encodeRfc5987(filename)}`;
}
