import { generatePublicId, isValidPublicId } from './public-id.util';

describe('public-id.util', () => {
  describe('generatePublicId', () => {
    it('should generate an 11-character base64url identifier', () => {
      for (let i = 0; i < 100; i++) {
        const id = generatePublicId();
        expect(id).toHaveLength(11);
        expect(id).toMatch(/^[A-Za-z0-9_-]{11}$/);
      }
    });

    it('should not repeat identifiers across a batch', () => {
      const ids = new Set(Array.from({ length: 1000 }, generatePublicId));
      expect(ids.size).toBe(1000);
    });
  });

  describe('isValidPublicId', () => {
    it('should accept a generated identifier', () => {
      expect(isValidPublicId(generatePublicId())).toBe(true);
    });

    it.each([
      ['too short', 'abc'],
      ['too long', 'abcdefghijkl'],
      ['outside the base64url alphabet', 'abcdefghij+'],
      ['with padding', 'abcdefghij='],
      ['empty', ''],
    ])('should reject a value that is %s', (_label, value) => {
      expect(isValidPublicId(value)).toBe(false);
    });

    it('should reject non-string values', () => {
      expect(isValidPublicId(undefined)).toBe(false);
      expect(isValidPublicId(12345678901)).toBe(false);
    });
  });
});
