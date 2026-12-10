import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { SOP_TOOL_CODES, sopToolFailure } from './sop-tool-codes';

/**
 * 실행기 코드 표를 두 스펙 미러와 견준다. 정본은 NERV `CLE-SOP-TOOL-OWNER` 「실행기 코드」이고 에러 코드 카탈로그
 * `CLE-API-ERRCODES` 는 아직 발행하지 않은 목록으로 같은 코드를 분류별로 적는다. 셋 중 하나만 바뀌면 여기서 걸린다.
 */

const REPO_ROOT = path.resolve(__dirname, '../../../../../..');

function readMirror(relative: string): string {
  return readFileSync(path.join(REPO_ROOT, relative), 'utf8');
}

/** `heading` 줄부터 다음 같은 단계 이상의 제목 전까지. */
function section(doc: string, heading: string): string {
  const lines = doc.split('\n');
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start < 0) throw new Error(`heading not found: ${heading}`);
  const level = heading.indexOf(' ');
  const end = lines.findIndex(
    (line, i) => i > start && /^#+ /.test(line) && line.indexOf(' ') <= level,
  );
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
}

function ownerTable(): Map<string, string> {
  const body = section(
    readMirror('spec/CLE-SOP/CLE-SOP-TOOL-OWNER.md'),
    '### 실행기 코드',
  );
  const rows = new Map<string, string>();
  for (const match of body.matchAll(
    /^\| `(SOP_TOOL_[A-Z_]+)` \| `([a-z_]+)` \|/gm,
  )) {
    rows.set(match[1], match[2]);
  }
  if (rows.size === 0) throw new Error('no executor code rows in OWNER mirror');
  return rows;
}

function catalogList(): Map<string, string> {
  const doc = readMirror('spec/CLE-API/CLE-API-ERRCODES.md');
  const anchor = doc.indexOf('[SOP 도구 실행기]');
  if (anchor < 0)
    throw new Error('SOP tool executor entry not found in catalog');
  const rows = new Map<string, string>();
  const tail = doc.slice(anchor).split('\n').slice(1);
  for (const line of tail) {
    const match = /^ {2}- `([a-z_]+)`: (.+)$/.exec(line);
    if (!match) break;
    for (const code of match[2].matchAll(/`(SOP_TOOL_[A-Z_]+)`/g)) {
      rows.set(code[1], match[1]);
    }
  }
  if (rows.size === 0) throw new Error('no executor codes in catalog mirror');
  return rows;
}

function codeTable(): Map<string, string> {
  return new Map(
    Object.entries(SOP_TOOL_CODES).map(([code, { errorClass }]) => [
      code,
      errorClass,
    ]),
  );
}

describe('SOP_TOOL_CODES', () => {
  it('matches the executor code table of CLE-SOP-TOOL-OWNER', () => {
    expect(codeTable()).toEqual(ownerTable());
  });

  it('matches the unpublished SOP tool list of CLE-API-ERRCODES', () => {
    expect(codeTable()).toEqual(catalogList());
  });

  it('gives every code a fixed English sentence', () => {
    for (const { message } of Object.values(SOP_TOOL_CODES)) {
      expect(message).toMatch(/^[A-Z][^{}$]*\.$/);
    }
  });
});

describe('sopToolFailure', () => {
  it('reads class and message from the table', () => {
    expect(sopToolFailure('SOP_TOOL_NOT_FOUND')).toEqual({
      ok: false,
      errorClass: 'not_found',
      code: 'SOP_TOOL_NOT_FOUND',
      message: SOP_TOOL_CODES.SOP_TOOL_NOT_FOUND.message,
    });
  });

  it('adds sourceCode and retryAfterMs only when given', () => {
    expect(
      sopToolFailure('SOP_TOOL_UNAVAILABLE', {
        sourceCode: 'HTTP_4XX',
        retryAfterMs: 2000,
      }),
    ).toMatchObject({ sourceCode: 'HTTP_4XX', retryAfterMs: 2000 });
    expect(sopToolFailure('SOP_TOOL_UNAVAILABLE')).not.toHaveProperty(
      'sourceCode',
    );
  });
});
