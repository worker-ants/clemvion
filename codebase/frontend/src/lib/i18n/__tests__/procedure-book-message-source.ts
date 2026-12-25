import fs from "node:fs";
import path from "node:path";

/**
 * 백엔드 절차집의 영문 표(승인 검증 · 정의 형식 에러)와 종류 이름 · 조건식 검사 코드 목록을 원문에서 읽는 테스트 도우미.
 *
 * 프런트 테스트는 백엔드 모듈을 import 하지 않는다. 그래서 {@link TABLES} 의 두 표와 `procedure-book-check-issues.ts` 의
 * `PROCEDURE_BOOK_CONDITION_SYNTAX_CODES` 를 정규식으로 읽는다. `codebase/backend/src` 디렉터리가 없는 격리 환경(백엔드가 아예 없거나 `package.json` 만 복사한
 * 이미지)에서만 `backendSourceAvailable` 이 false 이고 이 도우미를 쓰는 테스트는 건너뛴다. 백엔드 소스가 있는데
 * 원문 파일이 없으면(이름 · 위치를 바꾼 경우) 건너뛰지 않고 파일을 읽다가 실패한다.
 */

// __dirname = codebase/frontend/src/lib/i18n/__tests__ → 6단계 위가 저장소 루트다.
const repoRoot = path.resolve(__dirname, "..", "..", "..", "..", "..", "..");
const bookDir = path.join(repoRoot, "codebase/backend/src/modules/sop/book");
const issuesFile = path.join(bookDir, "procedure-book-check-issues.ts");

const TABLES = {
  check: { file: "procedure-book-check-messages.ts", name: "PROCEDURE_BOOK_CHECK_MESSAGES" },
  definition: { file: "procedure-book-definition-messages.ts", name: "PROCEDURE_BOOK_DEFINITION_MESSAGES" },
} as const;

type BackendTable = keyof typeof TABLES;

export const backendSourceAvailable = fs.existsSync(
  path.join(repoRoot, "codebase/backend/src"),
);

const STRING = String.raw`'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"`;

function unquote(literal: string): string {
  return literal.slice(1, -1).replace(/\\(.)/g, "$1");
}

function tableBody(table: BackendTable): string {
  const { file, name } = TABLES[table];
  const source = fs.readFileSync(path.join(bookDir, file), "utf8");
  const body = new RegExp(String.raw`export const ${name} = \{\n([\s\S]*?)\n\} as const;`).exec(source);
  if (!body)
    throw new Error(
      "백엔드 영문 표를 찾지 못했다. 이 도우미의 정규식을 표 모양에 맞춘다",
    );
  return body[1];
}

/** 문장 키와 영문 틀. 한 줄 또는 두 줄로 쓰인 `'키': '문장',` 을 읽는다. */
export function readBackendMessages(table: BackendTable): Record<string, string> {
  const entry = new RegExp(
    String.raw`^ {2}(${STRING}|\w+):\s*(${STRING}),$`,
    "gm",
  );
  return Object.fromEntries(
    [...tableBody(table).matchAll(entry)].map((match) => [
      /^['"]/.test(match[1]) ? unquote(match[1]) : match[1],
      unquote(match[2]),
    ]),
  );
}

/** 표에서 키로 시작하는 줄 수. 문장을 정규식이 읽지 못한 항목이 있으면 `readBackendMessages()` 의 수와 다르다. */
export function countBackendMessageKeys(table: BackendTable): number {
  return [...tableBody(table).matchAll(/^ {2}(?:['"\w]).*?:(?:\s|$)/gm)].length;
}

/** 정의 형식 에러의 `expected` · `received` 에 실리는 종류 이름 */
export function readBackendTypeNames(): string[] {
  const source = fs.readFileSync(path.join(bookDir, TABLES.definition.file), "utf8");
  const list = /export const PROCEDURE_BOOK_TYPE_NAMES = \[([^\]]+)\]/.exec(source);
  if (!list) return [];
  return [...list[1].matchAll(/'(\w+)'/g)].map((match) => match[1]);
}

/** 조건식 문장을 함께 쓰는 검사 코드 */
export function readBackendConditionSyntaxCodes(): string[] {
  const source = fs.readFileSync(issuesFile, "utf8");
  const list =
    /export const PROCEDURE_BOOK_CONDITION_SYNTAX_CODES = \[([^\]]+)\]/.exec(
      source,
    );
  if (!list) return [];
  return [...list[1].matchAll(/'([a-z-]+)'/g)].map((match) => match[1]);
}
