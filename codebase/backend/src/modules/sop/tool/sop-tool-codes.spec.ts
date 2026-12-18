import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { SOP_TOOL_CODES, sopToolFailure } from './sop-tool-codes';

/**
 * 실행기 코드 표를 두 스펙 미러와 견준다. 정본은 NERV `CLE-SOP-TOOL-OWNER` 「실행기 코드」이고 에러 코드 카탈로그
 * `CLE-API-ERRCODES-SOP` §6.27 은 같은 코드와 분류를 표로 등재한다. 셋 중 하나만 바뀌면 여기서 걸린다.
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

/** 미러 문서 `heading` 절의 표에서 코드 열과 분류 열을 코드 → 분류 맵으로 읽는다. */
function codeClassRows(relative: string, heading: string): Map<string, string> {
  const body = section(readMirror(relative), heading);
  const rows = new Map<string, string>();
  for (const match of body.matchAll(
    /^\| `(SOP_TOOL_[A-Z_]+)` \| `([a-z_]+)` \|/gm,
  )) {
    rows.set(match[1], match[2]);
  }
  if (rows.size === 0)
    throw new Error(`no executor code rows in ${relative} ${heading}`);
  return rows;
}

function ownerTable(): Map<string, string> {
  return codeClassRows('spec/CLE-SOP/CLE-SOP-TOOL-OWNER.md', '### 실행기 코드');
}

function catalogTable(): Map<string, string> {
  return codeClassRows(
    'spec/CLE-API/CLE-API-ERRCODES-SOP.md',
    '## 6.27 SOP 도구 실행기',
  );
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

  it('matches the §6.27 table of CLE-API-ERRCODES-SOP', () => {
    expect(codeTable()).toEqual(catalogTable());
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
