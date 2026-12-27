import { parseDocument, parseDocumentSegments } from './parser.factory';

describe('parseDocument', () => {
  it('should parse txt content', () => {
    const buffer = Buffer.from('Hello, plain text!');
    const result = parseDocument(buffer, 'txt');
    expect(result).toBe('Hello, plain text!');
  });

  it('should parse md content', () => {
    const buffer = Buffer.from('# Heading\n\nSome **bold** text.');
    const result = parseDocument(buffer, 'md');
    expect(result).toBe('# Heading\n\nSome **bold** text.');
  });

  it('should parse csv and convert rows to key-value pairs', () => {
    const csv = 'name,age\nAlice,30\nBob,25';
    const buffer = Buffer.from(csv);
    const result = parseDocument(buffer, 'csv');
    expect(result).toContain('name: Alice');
    expect(result).toContain('age: 30');
    expect(result).toContain('name: Bob');
    expect(result).toContain('age: 25');
  });

  // PDF 는 한도가 있는 워커(`KbPdfReader`)로만 읽는다.
  it.each(['exe', 'pdf'])(
    'should throw for unsupported file type %s',
    (fileType) => {
      const buffer = Buffer.from('data');
      expect(() => parseDocument(buffer, fileType)).toThrow(
        `Unsupported file type: ${fileType}`,
      );
    },
  );
});

describe('parseDocumentSegments', () => {
  it('should return one segment without metadata for txt', () => {
    const result = parseDocumentSegments(Buffer.from('one'), 'txt');
    expect(result).toEqual([{ text: 'one', metadata: {} }]);
  });

  it('should carry the section for md', () => {
    const buffer = Buffer.from('# First\n\nbody');
    const result = parseDocumentSegments(buffer, 'md');
    expect(result).toEqual([
      expect.objectContaining({ metadata: { section: 'First' } }),
    ]);
  });

  // CSV 는 행 단위 청커가, PDF 는 한도가 있는 워커(`KbPdfReader`)가 맡는다.
  it.each(['csv', 'pdf'])('should throw for %s', (fileType) => {
    expect(() => parseDocumentSegments(Buffer.from('data'), fileType)).toThrow(
      `Unsupported file type for segment parsing: ${fileType}`,
    );
  });
});
