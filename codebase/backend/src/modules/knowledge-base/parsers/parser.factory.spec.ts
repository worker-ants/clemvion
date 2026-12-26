import { buildPdf } from './__test-utils__/build-pdf';
import { parseDocument, parseDocumentSegments } from './parser.factory';

describe('parseDocument', () => {
  it('should parse txt content', async () => {
    const buffer = Buffer.from('Hello, plain text!');
    const result = await parseDocument(buffer, 'txt');
    expect(result).toBe('Hello, plain text!');
  });

  it('should parse md content', async () => {
    const buffer = Buffer.from('# Heading\n\nSome **bold** text.');
    const result = await parseDocument(buffer, 'md');
    expect(result).toBe('# Heading\n\nSome **bold** text.');
  });

  it('should parse pdf content', async () => {
    const buffer = buildPdf([[{ text: 'Hello, pdf!' }]]);
    const result = await parseDocument(buffer, 'pdf');
    expect(result).toBe('Hello, pdf!');
  });

  it('should parse csv and convert rows to key-value pairs', async () => {
    const csv = 'name,age\nAlice,30\nBob,25';
    const buffer = Buffer.from(csv);
    const result = await parseDocument(buffer, 'csv');
    expect(result).toContain('name: Alice');
    expect(result).toContain('age: 30');
    expect(result).toContain('name: Bob');
    expect(result).toContain('age: 25');
  });

  it('should throw for unsupported file type', async () => {
    const buffer = Buffer.from('data');
    await expect(parseDocument(buffer, 'exe')).rejects.toThrow(
      'Unsupported file type: exe',
    );
  });
});

describe('parseDocumentSegments', () => {
  it('should carry the 1-based page number for pdf', async () => {
    const buffer = buildPdf([[{ text: 'one' }], [{ text: 'two' }]]);
    const result = await parseDocumentSegments(buffer, 'pdf');
    expect(result).toEqual([
      { text: 'one', metadata: { page: 1 } },
      { text: 'two', metadata: { page: 2 } },
    ]);
  });
});
