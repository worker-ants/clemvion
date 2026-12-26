import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SOP_AUTHORING_FILE_EXTENSIONS,
  SOP_AUTHORING_FILE_MAX_BYTES,
  SOP_AUTHORING_PDF_MAX_PAGES,
  SOP_AUTHORING_SOURCE_MAX_CHARS,
} from "@/lib/api/sop-authoring";

// __dirname = .../codebase/frontend/src/components/procedure-book/__tests__
const FRONTEND_SRC = path.join(__dirname, "..", "..", "..");
const BACKEND_AUTHORING = path.join(FRONTEND_SRC, "..", "..", "backend", "src", "modules", "sop", "authoring");
const GUIDE_DIR = path.join(FRONTEND_SRC, "content", "docs", "06-integrations-and-config");

const read = (...parts: string[]) => fs.readFileSync(path.join(...parts), "utf8");

/** 백엔드 소스에서 `pattern` 의 첫 묶음을 읽는다. 모양이 바뀌어 찾지 못하면 실패한다. */
function backendValue(source: string, pattern: RegExp): string {
  const match = source.match(pattern);
  if (match === null) throw new Error(`백엔드 소스에서 ${pattern} 를 찾지 못했다. 코드가 바뀌었으면 이 테스트의 패턴을 고친다`);
  return match[1];
}
/** `5 * 1024 * 1024` 처럼 곱으로 쓴 수 */
const product = (text: string) =>
  text.split("*").reduce((total, factor) => total * Number(factor.trim().replaceAll("_", "")), 1);

/** 화면과 가이드에 적은 상한이 서버의 기본값과 같은지 본다. 백엔드 파일은 import 하지 않고 글로만 읽는다. */
describe("작성 어시스턴트 상한 백엔드 정의 대조", () => {
  const config = read(BACKEND_AUTHORING, "sop-authoring.config.ts");
  const chars = product(backendValue(config, /DEFAULT_LIMITS[^{]*\{[^}]*sourceChars:\s*([\d_]+)/));
  const bytes = product(backendValue(config, /MAX_FILE_BYTES = ([\d_ *]+);/));
  const pages = product(backendValue(config, /PDF_LIMITS = \{[^}]*pages:\s*([\d_]+)/));
  const kept = product(backendValue(config, /KEEP_COMPLETED = ([\d_]+);/));

  it("글자 수 · 파일 크기 · 쪽수가 같다", () => {
    expect(SOP_AUTHORING_SOURCE_MAX_CHARS).toBe(chars);
    expect(SOP_AUTHORING_FILE_MAX_BYTES).toBe(bytes);
    expect(SOP_AUTHORING_PDF_MAX_PAGES).toBe(pages);
  });

  it("받는 확장자가 같다", () => {
    const reader = read(BACKEND_AUTHORING, "source", "sop-authoring-source-reader.ts");
    const extensions = backendValue(reader, /\/\\\.\(([\w|]+)\)\$\/i\.exec\(name\)/)
      .split("|")
      .map((extension) => `.${extension}`);
    expect(extensions.toSorted()).toEqual([...SOP_AUTHORING_FILE_EXTENSIONS].toSorted());
  });

  it.each([
    [
      "procedure-books.mdx",
      /\n## 문서에서 초안 만들기\n([\s\S]*?)\n## /,
      { chars: /([\d,]+)자/g, megabytes: /(\d+)MB/g, pages: /(\d+)쪽/g, kept: /최근 (\d+)개/g },
    ],
    [
      "procedure-books.en.mdx",
      /\n## Draft from a document\n([\s\S]*?)\n## /,
      { chars: /([\d,]+) characters/g, megabytes: /(\d+) MB/g, pages: /(\d+) pages/g, kept: /latest (\d+)/g },
    ],
  ])("가이드 %s 의 수가 같다", (file, section, patterns) => {
    const text = read(GUIDE_DIR, file).match(section)?.[1] ?? "";
    const numbers = (pattern: RegExp) => [
      ...new Set([...text.matchAll(pattern)].map((match) => Number(match[1].replaceAll(",", "")))),
    ];
    expect(numbers(patterns.chars)).toEqual([chars]);
    expect(numbers(patterns.megabytes)).toEqual([bytes / 1024 / 1024]);
    expect(numbers(patterns.pages)).toEqual([pages]);
    expect(numbers(patterns.kept)).toEqual([kept]);
  });
});
