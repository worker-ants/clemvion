import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { procedureBooks as en } from "@/lib/i18n/dict/en/procedureBooks";
import { procedureBooks as ko } from "@/lib/i18n/dict/ko/procedureBooks";
import { YAML_FILES_MAX } from "../read-yaml-files";

// __dirname = .../codebase/frontend/src/components/procedure-book/__tests__
const FRONTEND_SRC = path.join(__dirname, "..", "..", "..");
const BACKEND_LIMITS = path.join(
  FRONTEND_SRC,
  "..",
  "..",
  "backend",
  "src",
  "modules",
  "sop",
  "procedure-books",
  "procedure-book-import-limits.ts",
);
const GUIDE_DIR = path.join(FRONTEND_SRC, "content", "docs", "06-integrations-and-config");

/** 백엔드 소스에서 숫자 상수의 값을 읽는다. 이름이나 모양이 바뀌어 찾지 못하면 실패한다. */
function backendLimit(source: string, name: string): number {
  const match = source.match(new RegExp(`export const ${name}\\s*=\\s*([\\d_]+);`));
  if (match === null) throw new Error(`${name} not found in ${BACKEND_LIMITS}`);
  return Number(match[1].replaceAll("_", ""));
}

/**
 * `pattern` 의 첫 묶음이 잡은 숫자를 겹치지 않게 모은다. 하나도 찾지 못하면 값이 다른 것이 아니라 문구가 바뀐 것이라
 * 패턴을 고치라고 알리며 실패한다. `where` 는 그 문구가 있는 곳이다.
 */
function numbersIn(where: string, text: string, pattern: RegExp): number[] {
  const numbers = [...text.matchAll(pattern)].map((match) => Number(match[1]));
  if (numbers.length === 0) {
    throw new Error(`${where} 에서 ${pattern} 에 맞는 문구를 찾지 못했다. 문구가 바뀌었으면 이 테스트의 패턴을 고친다`);
  }
  return [...new Set(numbers)];
}

const readGuide = (file: string) => fs.readFileSync(path.join(GUIDE_DIR, file), "utf8");

/**
 * 화면과 가이드에 적은 가져오기 한도가 서버의 값과 같은지 본다(REQ-SOPBOOK-047 · 048).
 * 백엔드 파일은 import 하지 않고 소스 텍스트에서 상수의 값만 읽는다.
 */
describe("절차집 가져오기 한도 백엔드 정의 대조", () => {
  const source = fs.readFileSync(BACKEND_LIMITS, "utf8");
  const maxFiles = backendLimit(source, "PROCEDURE_BOOK_IMPORT_MAX_FILES");
  const limitSeconds = backendLimit(source, "PROCEDURE_BOOK_IMPORT_TIME_LIMIT_MS") / 1_000;

  it("파일 선택기가 받는 파일 수가 같다", () => {
    expect(YAML_FILES_MAX).toBe(maxFiles);
  });

  it("시간 초과 안내 문구의 초가 같다", () => {
    expect(numbersIn("ko 사전 files.timedOut", ko.files.timedOut, /(\d+)초/g)).toEqual([limitSeconds]);
    expect(numbersIn("en 사전 files.timedOut", en.files.timedOut, /(\d+) seconds/g)).toEqual([limitSeconds]);
  });

  it.each([
    ["procedure-books.mdx", /(\d+)개까지 고를 수/g, /(\d+)초가 넘게 걸리면/g],
    ["procedure-books.en.mdx", /up to (\d+) (?:files )?at a time/g, /more than (\d+) seconds/g],
  ])("가이드 %s 의 파일 수와 초가 같다", (file, filesPattern, secondsPattern) => {
    const guide = readGuide(file);

    expect(numbersIn(file, guide, filesPattern)).toEqual([maxFiles]);
    expect(numbersIn(file, guide, secondsPattern)).toEqual([limitSeconds]);
  });
});
