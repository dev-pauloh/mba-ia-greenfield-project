import { buildAttachmentContentDisposition } from './content-disposition.util';

describe('buildAttachmentContentDisposition', () => {
  it('should build an attachment header for a plain ASCII name', () => {
    expect(buildAttachmentContentDisposition('holiday.mp4')).toBe(
      `attachment; filename="holiday.mp4"; filename*=UTF-8''holiday.mp4`,
    );
  });

  it('should strip accents in the fallback and percent-encode the UTF-8 name', () => {
    const header = buildAttachmentContentDisposition('férias ção.mp4');

    expect(header).toContain('filename="ferias cao.mp4"');
    expect(header).toContain(
      `filename*=UTF-8''f%C3%A9rias%20%C3%A7%C3%A3o.mp4`,
    );
  });

  it('should replace characters that cannot be represented in ASCII', () => {
    const header = buildAttachmentContentDisposition('日本語.mp4');

    expect(header).toContain('filename="___.mp4"');
    expect(header).toContain(
      `filename*=UTF-8''%E6%97%A5%E6%9C%AC%E8%AA%9E.mp4`,
    );
  });

  it('should keep quotes and backslashes out of the quoted fallback', () => {
    const header = buildAttachmentContentDisposition('my "best" \\clip.mp4');

    expect(header).toContain('filename="my _best_ _clip.mp4"');
    expect(header).toContain(`filename*=UTF-8''my%20%22best%22%20%5Cclip.mp4`);
  });

  it('should percent-encode the characters RFC 5987 forbids in filename*', () => {
    const header = buildAttachmentContentDisposition(`it's (1)*.mp4`);

    expect(header).toContain(`filename*=UTF-8''it%27s%20%281%29%2A.mp4`);
  });

  it('should not let line breaks reach the header', () => {
    const header = buildAttachmentContentDisposition(
      'a\r\nSet-Cookie: x=1.mp4',
    );

    expect(header).not.toMatch(/[\r\n]/);
  });

  it('should fall back to a generic name when nothing ASCII is left', () => {
    expect(buildAttachmentContentDisposition('')).toContain(
      'filename="download"',
    );
  });
});
