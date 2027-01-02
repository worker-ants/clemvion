import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import matter from "gray-matter";

import { walkTree } from "./tree-walk";
import { collectMdxFiles, repoRoot } from "./impl-anchor-parse";
import {
  scanIdentifierCitations,
  collectSourceTokens,
  collectEnvDeclarations,
  collectQuotedLiterals,
  collectMessagePrefixes,
  collectCatalogCodes,
  isMessagePrefixOnly,
  computeNonEmittedOffenders,
  matchTokens,
  GUIDE_EXTERNAL_VOCABULARY,
  GUIDE_NON_EMITTED_VOCABULARY,
  type CitationAxis,
} from "./guide-identifier-scan";

/** 허용목록 상한 — 넘으면 통과가 아니라 **결정**을 강제한다. */
const EXTERNAL_VOCABULARY_CAP = 5;

/**
 * 발행-예외 목록 상한. 거울상 목록과 **같은 값**으로 둔다 — 두 목록은 제약이 반대일
 * 뿐 "예외가 늘면 설계를 다시 본다" 는 성격이 같다.
 */
const NON_EMITTED_VOCABULARY_CAP = 5;

/**
 * **유저 가이드가 이름 붙인 식별자는 실재해야 한다.**
 *
 * 에러 코드(`MAKESHOP_API_ERROR` 류)와 **환경변수**(`MCP_INSECURE_URL_ALLOWED` 류) 둘 다가
 * 대상이다. 후자는 `#1328` 이 손으로 고친 뒤 4개월간 아무도 몰랐던 클래스이고,
 * `#1330` 의 문맥-게이팅 축은 **그것을 못 잡았다**(스캐너 상단의 실측표).
 *
 * 소유 문서는 NERV `CLE-ENG-GUIDEEVIDENCE` 다(「빌드 가드」 의 「가이드 → 코드 대조 가드」 표,
 * 결정은 R-6, NERV Task `CLE-T-GTSEDT`). 자매 `impl-anchor-existence.test.ts` 와
 * **방향이 같고(가이드 → 코드) 표면이 다르다**.
 */
const root = repoRoot();

/**
 * 발행 축의 탈출구로 쓰는 에러 코드 카탈로그 — NERV `CLE-API-ERRCODES` 의 저장소 미러
 * (저장소 루트 기준). 이 문서의 「6. 카탈로그」 절과 하위 문서(`CLE-API-ERRCODES-*`)의
 * `## 6.N` 절만 탈출구로 쓴다(`catalogSection` · `childCatalogSections`).
 *
 * 크기 한도 정리(NERV Task `CLE-T-H8JK7M`)로 카탈로그 표는 하위 문서로 옮겼다. 부모의
 * 「6. 카탈로그」 절에는 설명과 다른 문서가 가리키는 절 앵커만 남았다.
 *
 * 옛 스펙 트리의 `spec/5-system/3-error-handling.md` §1 을 읽었다. 그 트리는 전환 단계 5 에서
 * 지웠다. 미러는 손으로 고치지 않는다. 구현하는 PR 이
 * `pull.py --task <CLE-T-…>` 로 받는다(이 경로로 옮긴 PR 은 NERV Task `CLE-T-RXMB2X`).
 *
 * 형제 가드 `redis-fail-open-catalog` 는 NERV 표기에 묶이지 않으려고 스펙 대조를 걷었다. 이
 * 가드가 미러를 읽어도 되는 것은 카탈로그를 요구 조건이 아니라 탈출구로만 쓰기 때문이다.
 * 미러가 낡으면 탈출구가 좁아질 뿐 거짓 GREEN 은 생기지 않는다. 절 제목 결합은 의도한
 * fail-closed 다. 제목이 바뀌면 조용히 빈 카탈로그가 되는 대신 멈춘다.
 */
const ERROR_CODE_CATALOG = "spec/CLE-API/CLE-API-ERRCODES.md";

/** 탈출구로 인정하는 절의 제목. 미러의 다른 절(은퇴 코드 · Rationale 등)은 읽지 않는다. */
const CATALOG_SECTION_HEADING = "## 6. 카탈로그";

/**
 * 카탈로그 미러 문서 전체를 읽는다. 파일이 없으면 **빈 문자열이 아니라 throw** 한다.
 *
 * 빈 카탈로그는 탈출구만 닫으므로 베이스라인은 그대로 통과한다. 그래서 미러가 사라진
 * 사실이 조용히 묻힌다. 종전 판은 `readFileSync` 를 맨손으로 불러 수집 단계에서
 * ENOENT 로 스위트 전체가 죽었다. 이제는 되살리는 명령을 메시지에 적는다. 미러는 저장소에
 * 커밋돼 있으므로 지운 경우는 `git restore` 로 되돌린다.
 */
function readErrorCodeCatalogMirror(repo: string): string {
  const abs = path.join(repo, ERROR_CODE_CATALOG);
  if (!fs.existsSync(abs)) {
    throw new Error(
      `에러 코드 카탈로그 미러 ${ERROR_CODE_CATALOG} 가 없다(NERV CLE-API-ERRCODES 의 미러). ` +
        `지웠다면 git restore ${ERROR_CODE_CATALOG} 로 되돌린다. NERV 에서 새로 받으려면 ` +
        "python3 .claude/tools/nerv-mirror/pull.py --task <CLE-T-…> --spec CLE-API-ERRCODES " +
        "를 쓴다(<CLE-T-…> 는 클레임한 Task 키).",
    );
  }
  return fs.readFileSync(abs, "utf8");
}

/** 카탈로그 하위 문서 미러의 위치와 파일 이름 접두. 부모와 같은 영역 폴더에 있다. */
const ERROR_CODE_CATALOG_DIR = "spec/CLE-API";
const ERROR_CODE_CATALOG_CHILD_PREFIX = "CLE-API-ERRCODES-";

/** 하위 문서에서 탈출구로 인정하는 절 제목. `## 6.5 워크플로우 실행` 처럼 §6 의 소절 번호로 시작한다. */
const CHILD_CATALOG_HEADING = /^## 6\.\d+ /;

/**
 * 카탈로그 하위 문서 미러를 모두 읽는다. 하나도 없으면 throw 한다.
 *
 * 목록을 손으로 적지 않고 파일 이름 접두로 찾는다. NERV 에 하위 문서가 늘어도 이 가드를 고칠
 * 필요가 없다. 미러가 빠진 하위 문서는 탈출구만 좁히므로 거짓 GREEN 은 생기지 않는다.
 */
function readErrorCodeCatalogChildren(
  repo: string,
): { file: string; text: string }[] {
  const dir = path.join(repo, ERROR_CODE_CATALOG_DIR);
  const files = fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter(
          (f) =>
            f.startsWith(ERROR_CODE_CATALOG_CHILD_PREFIX) && f.endsWith(".md"),
        )
        .sort()
    : [];
  if (files.length === 0) {
    throw new Error(
      `에러 코드 카탈로그 하위 문서 미러(${ERROR_CODE_CATALOG_DIR}/${ERROR_CODE_CATALOG_CHILD_PREFIX}*.md)가 없다. ` +
        `지웠다면 git restore ${ERROR_CODE_CATALOG_DIR} 로 되돌린다.`,
    );
  }
  return files.map((f) => ({
    file: f,
    text: fs.readFileSync(path.join(dir, f), "utf8"),
  }));
}

/**
 * 하위 문서 본문에서 `## 6.N` 절만 모아 낸다. 각 절은 제목 줄부터 다음 `## ` 제목 직전까지다.
 * 개요 · 예외 · 은퇴 코드 · Rationale 절은 읽지 않는다. 해당 절이 없는 문서는 빈 문자열이다.
 */
function childCatalogSections(childText: string): string {
  const out: string[] = [];
  let inSection = false;
  for (const line of childText.split("\n")) {
    if (line.startsWith("## ")) inSection = CHILD_CATALOG_HEADING.test(line);
    if (inSection) out.push(line);
  }
  return out.join("\n");
}

/**
 * 부모의 「6. 카탈로그」 절과 하위 문서의 `## 6.N` 절을 합친다. 하위 문서에 `## 6.N` 절이
 * 하나도 없으면 throw 한다. 절 제목 형식이 바뀌면 빈 카탈로그가 되는 대신 멈춘다.
 */
function catalogSources(repo: string): string[] {
  const childSections = readErrorCodeCatalogChildren(repo)
    .map((c) => childCatalogSections(c.text))
    .filter((t) => t.length > 0);
  if (childSections.length === 0) {
    throw new Error(
      "에러 코드 카탈로그 하위 문서에 `## 6.N` 절이 없다. 절 제목이 바뀌었다면 CHILD_CATALOG_HEADING 을 맞춘다.",
    );
  }
  return [catalogSection(readErrorCodeCatalogMirror(repo)), ...childSections];
}

/**
 * 미러 본문에서 「6. 카탈로그」 절만 잘라 낸다. 제목 줄부터 다음 `## ` 제목 직전까지다.
 *
 * 미러 전체를 넘기면 은퇴 코드 · 예시 · Rationale 의 백틱 코드도 발행 축의 탈출구가 된다.
 * 옛 판은 옛 트리 문서의 §1 을 읽었으므로 이 절이 그 자리다. 절 제목이 바뀌면 빈 문자열
 * 대신 throw 한다. 빈 카탈로그는 탈출구만 조용히 닫기 때문이다.
 */
function catalogSection(mirrorText: string): string {
  const lines = mirrorText.split("\n");
  const start = lines.findIndex((l) => l.trim() === CATALOG_SECTION_HEADING);
  if (start < 0) {
    throw new Error(
      `에러 코드 카탈로그 미러에 「${CATALOG_SECTION_HEADING}」 절이 없다. ` +
        "절 제목이 바뀌었다면 CATALOG_SECTION_HEADING 을 맞춘다.",
    );
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  return [lines[start], ...(end < 0 ? rest : rest.slice(0, end))].join("\n");
}

/**
 * **«소스» 의 정의는 이 파일 안에서 하나여야 한다.**
 *
 * 기준집합(`sourceTexts`)은 `backend/src ∪ packages` 를 읽는데 `where` 검증의 파일
 * 탐색(`resolveSourceLines`)은 `backend/src` 만 걸고 있었다 — 같은 기능 안에 «백엔드
 * 소스» 정의가 **둘** 이었다 (`/ai-review` `review/code/2026/09/13/22_06_10`
 * architecture WARNING#1).
 *
 * 오늘 등록 3항목은 전부 `backend/src` 를 가리켜 **발화하지 않는다**. 그래서 위험한
 * 종류다 — 다음 항목이 `packages/` 소스를 `where` 로 인용하면 발행 축 판정은 정상인데
 * `where` 검증만 *"파일을 유일하게 특정할 수 없다"* 로 **거짓 실패**한다.
 */
const SOURCE_ROOTS = ["codebase/backend/src", "codebase/packages"];
const skipBuildDirs = (name: string): boolean =>
  name === "node_modules" || name === "dist" || name === "build";

const readIfPresent = (rel: string): string[] => {
  const abs = path.join(root, rel);
  return fs.existsSync(abs) ? [fs.readFileSync(abs, "utf8")] : [];
};
const envExampleTexts = [
  ...readIfPresent("codebase/backend/.env.example"),
  ...readIfPresent("codebase/frontend/.env.example"),
];

/**
 * `파일.ts#심볼` 참조 한 건의 문제를 낸다(없으면 null). 심볼이 파일에 없으면 문제다.
 * 심볼이 토큰과 다르면 심볼이 든 줄 중 하나는 토큰도 담아야 한다. 심볼이 토큰과 같은
 * 문자열이면 두 번째 검사가 첫 번째와 같아서 심볼 존재만 본다(동어반복을 검사인 척하지 않는다).
 */
function symbolRefProblem(
  lines: readonly string[],
  token: string,
  symbol: string,
): string | null {
  const symbolRe = new RegExp(`\\b${symbol}\\b`);
  const symbolLines = lines.filter((l) => symbolRe.test(l));
  if (symbolLines.length === 0) return "심볼이 파일에 없다";
  if (symbol !== token && !symbolLines.some((l) => l.includes(token))) {
    return "의 줄에 토큰이 없다";
  }
  return null;
}

/**
 * `where` 에서 `파일.ts:줄` · `파일.ts#심볼` 참조를 **전부** 뽑고, **뽑히지 않고 남은 것**을
 * 함께 낸다.
 *
 * 형식은 `<위치들> — <산문>` 이고, 위치 여럿은 가운뎃점(`·`)으로 잇는다.
 *
 * `파일.ts#심볼` 은 줄 번호 대신 식별자로 위치를 가리킨다. 다른 작업이 그 파일의 줄을
 * 옮겨도 깨지지 않는다(줄 번호 항목은 실제로 엔진 수정 때마다 함께 고쳐 왔다). 검증은
 * 그 심볼이 있는 줄 중 하나가 토큰도 담는지 본다. 등록 항목은 `파일.ts#심볼` 만 쓴다.
 * 파서가 `파일.ts:줄` 도 읽는 것은 그 표기를 잔여 없이 집어내 거부하기 위해서다.
 *
 * **왜 잔여를 함께 내는가**: 정규식만 두면 다음 항목이 `a.ts:10, 20` 처럼 다른 구분자를
 * 쓸 때 **앞쪽만 먹고 나머지를 조용히 버린다**. `refs.length === 0` 가드는 그것을 못 잡는다 —
 * 이 배치가 방금 고친 *"여러 위치 중 일부만 검증됨"* 결함이 **실패 모드만 바꿔 재발**한다
 * (`/ai-review` `review/code/2026/09/13/22_06_10` maintainability WARNING#3).
 *
 * 판정은 *"어떤 구분자를 쓸까"* 를 **추측하지 않는다.** 구분자 목록을 늘리는 방식은
 * 원리적으로 틀렸다 — 다음 구분자를 또 모른다. 대신 **머리 부분(` — ` 앞)에 참조와
 * 구분자 말고는 아무것도 남지 않을 것**을 요구한다. 남으면 그게 잔여다.
 */
type WhereRef =
  | { file: string; line: number }
  | { file: string; symbol: string };

function parseWhereRefs(where: string): {
  refs: WhereRef[];
  residue: string;
} {
  const head = where.split(" — ")[0];
  const refs: WhereRef[] = [];
  let rest = head;
  for (const m of head.matchAll(/([\w./-]+\.ts)(?::(\d+(?:·\d+)*)|#(\w+))/g)) {
    const file = m[1];
    if (m[3] !== undefined) {
      refs.push({ file, symbol: m[3] });
    } else {
      for (const n of m[2].split("·")) refs.push({ file, line: Number(n) });
    }
    rest = rest.replace(m[0], "");
  }
  return { refs, residue: rest.replace(/[\s·]/g, "") };
}

/**
 * 목록의 모든 항목이 **여전히 가이드에 인용되는지**. 두 목록이 같은 판정을 쓴다.
 *
 * **`staleGuideEntries` 로 이름을 바꿨다** — 첫 판은 `staleEntries` 였는데
 * `repo-guards/__tests__/internal-package-registration-guard.ts:129` 에 **export 된 동명
 * 함수**가 이미 있었고 시그니처가 다르다(`(string[], string[])` vs 여기)
 * (`--impl-done` `review/consistency/2026/09/13/20_34_48` naming_collision WARNING#5).
 * **이름을 정하기 전에 grep 하지 않은 것이 원인**이고, 이 저장소가 이미 적어 둔 규칙이다 —
 * *"새 식별자는 후보 토큰이 grep 0건임을 먼저 보여라."*
 */
function staleGuideEntries(
  list: readonly { token: string }[],
  cited: ReadonlySet<string>,
): string[] {
  return list.filter((e) => !cited.has(e.token)).map((e) => e.token);
}

/**
 * `basename` 으로 소스 파일을 찾아 줄 배열을 준다. **파일당 한 번만** 트리를 순회한다.
 *
 * 유일하게 특정되지 않으면(0건·2건 이상) `null` — 호출부가 그것을 결함으로 보고한다.
 */
const sourceLinesCache = new Map<string, string[] | null>();
function resolveSourceLines(file: string): string[] | null {
  const key = path.basename(file);
  const hit = sourceLinesCache.get(key);
  if (hit !== undefined) return hit;
  const found = walkTree(root, SOURCE_ROOTS, {
    skipDir: skipBuildDirs,
    includeFile: (n) => n === key,
  });
  const value =
    found.length === 1
      ? fs.readFileSync(found[0].absPath, "utf8").split("\n")
      : null;
  sourceLinesCache.set(key, value);
  return value;
}

describe("유저 가이드 식별자 실재성 가드", () => {
  const mdxFiles = collectMdxFiles(root, "codebase/frontend/src/content/docs");

  // 기준집합 = 소스 토큰 ∪ env 선언처.
  // frontend 소스는 **넣지 않는다** — 넣으면 가이드가 인용한 이름이 프런트 라벨 맵으로
  // 자기를 증명한다(실측: 넣어도 오늘은 GREEN 이라 그 실수는 **조용히** 통과한다).
  const sourceTexts = walkTree(root, SOURCE_ROOTS, {
    skipDir: skipBuildDirs,
    includeFile: (name) => name.endsWith(".ts"),
  }).map((f) => fs.readFileSync(f.absPath, "utf8"));

  // **`docker-compose*` 로 좁힌다.** 종전 판은 루트의 모든 `.yml`/`.yaml` 을 읽어
  // `pnpm-lock.yaml`(784KB)·`pnpm-workspace.yaml` 까지 매 실행마다 정규식 스캔했다 —
  // 오늘 매치는 0건이라 무해했지만 **이름과 JSDoc 이 약속한 범위보다 구현이 넓었다**.
  // (`#1330` 이 "문서한 보장이 구현보다 넓으면 안 된다" 를 배운 것의 거울상 — 이번엔
  // 구현이 이름보다 넓다. 어느 쪽이든 다음 사람이 틀린 것을 믿게 된다.)
  const composeTexts = fs
    .readdirSync(root)
    .filter((f) => /^docker-compose.*\.ya?ml$/.test(f))
    .map((f) => fs.readFileSync(path.join(root, f), "utf8"));

  const sourceTokens = collectSourceTokens(sourceTexts);
  const envTokens = collectEnvDeclarations(envExampleTexts, composeTexts);
  const basis = new Set([...sourceTokens, ...envTokens]);

  const citations = mdxFiles.flatMap((abs) =>
    scanIdentifierCitations(fs.readFileSync(abs, "utf8")).map((c) => ({
      ...c,
      file: path.relative(root, abs),
    })),
  );

  const allowed = new Set(GUIDE_EXTERNAL_VOCABULARY.map((e) => e.token));

  // ── 발행 축 ────────────────────────────────────────────────────────────────
  // 기준집합과 **다른 소스 뷰**를 쓴다: 기준집합은 "이 이름이 어디든 있나" 를, 이쪽은
  // "따옴표가 토큰만 감쌌나 / 접두로만 붙나" 를 본다. 같은 `sourceTexts` 를 재사용한다.
  const quotedLiterals = collectQuotedLiterals(sourceTexts);
  const messagePrefixes = collectMessagePrefixes(sourceTexts);
  const catalogCodes = collectCatalogCodes(catalogSources(root));
  const registeredNonEmitted = new Set(
    GUIDE_NON_EMITTED_VOCABULARY.map((e) => e.token),
  );

  /** 정본(`guide-identifier-scan.ts`)을 이 코퍼스에 묶은 얇은 래핑. */
  const prefixOnly = (token: string): boolean =>
    isMessagePrefixOnly(token, messagePrefixes, quotedLiterals);

  /** 판정 정본에 넘길 네 집합. 베이스라인과 대조군이 **같은 번들**을 쓴다. */
  const sets = {
    messagePrefixes,
    quotedLiterals,
    catalogCodes,
    registered: registeredNonEmitted,
  };

  // ── vacuity floors ──────────────────────────────────────────────────────────
  it("코퍼스를 실제로 적재한다 (vacuity floor)", () => {
    expect(mdxFiles.length).toBeGreaterThan(50); // 실측 92
    expect(sourceTexts.length).toBeGreaterThan(500);
    expect(sourceTokens.size).toBeGreaterThan(800); // 실측 1,743종
    // 두 source root 가 **각각** 적재됐음을 데이터로 — 합계만 보면 한쪽 오타가 묻힌다.
    expect(sourceTokens.has("MODEL_CONFIG_NOT_FOUND")).toBe(true); // backend/src
    expect(sourceTokens.has("EXPR_SYNTAX_ERROR")).toBe(true); //     packages
  });

  it("env 선언처 수집기가 살아 있다 (오늘 판정은 지탱하지 않는다)", () => {
    // **이 floor 는 "병합이 일을 한다" 를 주장하지 않는다** — 뮤턴트로 확인했듯 이 병합을
    // 통째로 빼도 스위트는 GREEN 이다(가이드가 인용하는 env 변수 8종이 전부 소스에도 있다).
    // 여기서 고정하는 것은 **수집기가 조용히 0종을 돌려주지 않는다**는 것뿐이다.
    // 병합을 남기는 이유는 내일의 오탐 방지 — 스캐너 docstring 참조.
    const envOnly = [...envTokens].filter((t) => !sourceTokens.has(t));
    expect(envOnly.length).toBeGreaterThan(5); // 실측 21종
    expect(envTokens.has("POSTGRES_PASSWORD")).toBe(true); // compose 주입 전용
    // 오늘 인용되는 env-only 토큰은 0종이라는 사실 자체를 고정한다 — 훗날 1종이 되면
    // 이 단언이 RED 가 되고, 그때 병합이 **실제로** 지탱하기 시작했다는 신호다.
    const citedTokens = new Set(citations.map((c) => c.token));
    expect(envOnly.filter((t) => citedTokens.has(t))).toEqual([]);
  });

  it("실제 코퍼스의 특정 파일·토큰을 이름으로 고정한다", () => {
    // **총량 floor 는 개별 토큰 하나가 사라져도 통과한다.** `#1330` 스위트에는 이런 명명
    // 회귀 단언이 있었는데 이번 재작성에서 전부 합성 fixture 로 갈아치우며 사라졌다
    // (`/ai-review` `review/code/2026/09/13/14_41_14` testing WARNING#6).
    // 좁은 회귀 형태를 이름으로 되돌린다.
    const discord = citations.filter(
      (c) => c.file.endsWith("discord.en.mdx") && c.axis === "backtick",
    );
    expect(discord.map((c) => c.token)).toContain(
      "EXECUTION_TIME_LIMIT_EXCEEDED",
    );

    // env 변수 축도 실제 파일로 고정 — 이 가드가 넓어진 **이유**가 env 축이다.
    const mcp = citations.filter((c) => c.file.endsWith("mcp-servers.mdx"));
    expect(mcp.map((c) => c.token)).toContain("MCP_ALLOW_INSECURE_URL");
  });

  it("세 축이 모두 후보를 낸다 (축이 조용히 죽는 것 방지)", () => {
    const byAxis = (axis: CitationAxis): number =>
      citations.filter((c) => c.axis === axis).length;
    expect(byAxis("field-table")).toBeGreaterThan(10);
    expect(byAxis("code-field")).toBeGreaterThan(0);
    expect(byAxis("backtick")).toBeGreaterThan(100);
  });

  // ── baseline ────────────────────────────────────────────────────────────────
  it("가이드가 적은 모든 식별자가 실재한다 (베이스라인 0)", () => {
    const missing = citations.filter(
      (c) => !basis.has(c.token) && !allowed.has(c.token),
    );
    expect(
      missing.map((c) => `${c.file}:${c.line} [${c.axis}] ${c.token}`),
    ).toEqual([]);
  });

  // ── 발행 축 (베이스라인) ────────────────────────────────────────────────────
  describe("발행 축 — 가이드가 «코드» 로 부르는 것이 코드인가", () => {
    it("접두 전용이면서 카탈로그에도 없는 인용은 **등록돼 있다** (베이스라인 0)", () => {
      // **정본을 부른다.** 종전엔 이 자리에서 `.filter(...)` **세 개**를 손으로 이어 붙였고,
      // 아래 `[한계]`·`[대조군]` 은 그것과 **분리된 병렬 구현**이었다 — 그래서 실제 체인에서
      // 카탈로그 필터를 지워도 71/71 GREEN 이었다
      // (`review/code/2026/09/13/20_57_13` testing WARNING#1, 리뷰어가 뮤테이션으로 관측).
      expect(
        computeNonEmittedOffenders(
          citations.map((c) => c.token),
          sets,
        ),
      ).toEqual([]);
    });

    it("[vacuity] 세 수집기가 실제로 뭔가를 걷었다", () => {
      // 셋 중 하나가 빈 집합이면 위 단언이 **아무것도 안 보고** 통과한다.
      expect(quotedLiterals.size).toBeGreaterThan(200); // 실측 다수
      expect(messagePrefixes.size).toBeGreaterThan(3);
      expect(catalogCodes.size).toBeGreaterThan(100); // 실측 170 (「6. 카탈로그」 절, 2026-10-03). 하위 문서로 나눈 뒤에도 같은 규모다
    });

    it("카탈로그는 NERV `CLE-API-ERRCODES` 의 미러를 읽는다", () => {
      // 경로 상수가 다른 미러 문서를 가리켜도 백틱 코드는 50개를 넘길 수 있다. 그래서
      // 규모 대신 미러 frontmatter 의 `id` 로 대상 문서를 고정한다.
      // 옵션 객체 `{}` 는 gray-matter 의 내용 캐시를 우회한다. 옵션 없이 부르면 내용을 키로
      // 캐시하고, 파싱이 던진 내용도 다음 호출에서 빈 `data` 로 돌려준다.
      const { data } = matter(readErrorCodeCatalogMirror(root), {});
      expect(data.id).toBe("CLE-API-ERRCODES");
    });

    it("카탈로그 미러가 없으면 빈 카탈로그가 아니라 throw 한다", () => {
      // 빈 카탈로그는 탈출구만 닫아 베이스라인이 그대로 통과한다. 미러가 사라진 사실이
      // 묻히지 않게 되살리는 명령을 알리며 멈춰야 한다.
      //
      // `CLE-API-ERRCODES` 만으로 단언하면 가드를 지워도 통과한다. `readFileSync` 의
      // ENOENT 메시지에도 그 경로가 들어 있기 때문이다. 그래서 가드 메시지에만 있는
      // 명령 조각으로 단언하고 ENOENT 가 아님을 함께 본다.
      const tmp = fs.mkdtempSync(
        path.join(os.tmpdir(), "guide-ident-catalog-"),
      );
      try {
        const read = () => readErrorCodeCatalogMirror(tmp);
        expect(read).toThrow(
          /pull\.py --task <CLE-T-…> --spec CLE-API-ERRCODES/,
        );
        expect(read).toThrow(/git restore spec\/CLE-API\/CLE-API-ERRCODES\.md/);
        expect(read).not.toThrow(/ENOENT/);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    it("카탈로그 코드는 「6. 카탈로그」 절에서만 걷는다", () => {
      // 미러 전체를 읽으면 은퇴 코드 · 예시 · Rationale 의 백틱 코드도 탈출구가 된다.
      const text = [
        "---",
        'id: "X"',
        "---",
        "## 5. 은퇴 코드",
        "`RETIRED_CODE`",
        "## 6. 카탈로그",
        "### 6.1 소절",
        "`IN_CATALOG`",
        "## 미결 사항",
        "`AFTER_CATALOG`",
      ].join("\n");
      expect([...collectCatalogCodes([catalogSection(text)])]).toEqual([
        "IN_CATALOG",
      ]);
    });

    it("하위 문서에서는 `## 6.N` 절만 걷는다", () => {
      // 하위 문서의 개요 · 은퇴 코드 · Rationale 의 백틱 코드는 탈출구가 아니다.
      const text = [
        "---",
        'id: "X"',
        "---",
        "## 개요",
        "`IN_OVERVIEW`",
        "## 6.5 워크플로우 실행",
        "`IN_SECTION_A`",
        "### 6.5.1 소절",
        "`IN_SUBSECTION`",
        "## 6.16 재실행 (도메인 문서 참조)",
        "`IN_SECTION_B`",
        "## Rationale",
        "`IN_RATIONALE`",
      ].join("\n");
      expect(
        [...collectCatalogCodes([childCatalogSections(text)])].sort(),
      ).toEqual(["IN_SECTION_A", "IN_SECTION_B", "IN_SUBSECTION"]);
    });

    it("카탈로그 하위 문서 미러가 없으면 throw 한다", () => {
      const tmp = fs.mkdtempSync(
        path.join(os.tmpdir(), "guide-ident-catalog-child-"),
      );
      try {
        expect(() => readErrorCodeCatalogChildren(tmp)).toThrow(
          /CLE-API-ERRCODES-\*\.md/,
        );
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    it("하위 문서가 카탈로그 코드의 대부분을 낸다", () => {
      // 부모 절만 읽는 옛 판으로 되돌아가면 이 단언이 RED 가 된다(부모 절에는 표 행이 없다).
      const parentOnly = collectCatalogCodes([
        catalogSection(readErrorCodeCatalogMirror(root)),
      ]);
      expect(catalogCodes.size - parentOnly.size).toBeGreaterThan(100);
    });

    it("「6. 카탈로그」 절이 없으면 throw 한다", () => {
      // 절 제목이 바뀌면 빈 문자열이 나와 탈출구가 조용히 닫힌다. 그 대신 멈춘다.
      expect(() => catalogSection("## 6. 코드 목록\n`X_Y`\n")).toThrow(
        /6\. 카탈로그/,
      );
    });

    it("등록된 항목이 **실제로 접두 전용**이다 (죽은 등록 방지)", () => {
      // 등록만 해 두고 실제로는 발행되기 시작하면 이 항목은 **거짓말**이 된다.
      // 그때 이 단언이 RED 로 알리고, 항목을 지우라는 신호가 된다.
      const notActuallyPrefixOnly = GUIDE_NON_EMITTED_VOCABULARY.filter(
        (e) => !prefixOnly(e.token),
      );
      expect(notActuallyPrefixOnly.map((e) => e.token)).toEqual([]);
    });

    it("등록된 항목이 **기준집합에 있다** (외부 어휘 목록과 제약이 반대)", () => {
      // `GUIDE_EXTERNAL_VOCABULARY` 는 *"기준집합에 없을 것"*, 이쪽은 *"있을 것"*.
      // 제약이 정확히 반대라 두 목록은 합칠 수 없다 — 합치면 예외 하나가 두 축을 덮는다.
      const notInBasis = GUIDE_NON_EMITTED_VOCABULARY.filter(
        (e) => !basis.has(e.token),
      );
      expect(notInBasis.map((e) => e.token)).toEqual([]);
    });

    it("각 항목이 **어디서** 접두가 붙는지와 사유를 밝힌다", () => {
      for (const entry of GUIDE_NON_EMITTED_VOCABULARY) {
        expect(entry.where.trim().length).toBeGreaterThan(10);
        expect(entry.why.trim().length).toBeGreaterThan(30);
      }
    });

    it("`where` 의 `파일:줄` · `파일#심볼` 이 **실제로 그 토큰을 담는다** (프리텍스트 방지)", () => {
      // `/ai-review`(`review/code/2026/09/13/19_23_22` testing WARNING#6):
      // `where` 가 단언 없는 산문이면
      // 소스가 움직여도 아무도 모른다. 이 저장소는 자매 축(`impl-anchor-existence`)에서
      // 이미 grep 강제를 쓰고 있어 **이 목록만 예외였다**.
      // **첫 판은 `.exec()` 단일 매치였다** — `where` 가 `파일:7121·7125` 처럼 **여러
      // 위치**를 인용하면 **둘째부터 한 번도 검증되지 않았다**. 리뷰어가 둘째 줄 번호를
      // 없는 값으로 바꾸는 뮤테이션으로 63/63 GREEN 을 관측해 증명했다
      // (`review/code/2026/09/13/19_51_33` testing WARNING#2).
      // 지금은 `where` 안의 **모든** 위치를 걷는다.
      const broken: string[] = [];
      for (const entry of GUIDE_NON_EMITTED_VOCABULARY) {
        const { refs, residue } = parseWhereRefs(entry.where);
        if (residue !== "") {
          broken.push(
            `${entry.token}: where 의 위치 부분에 참조가 아닌 것이 남는다 — «${residue}»`,
          );
          continue;
        }
        if (refs.length === 0) {
          broken.push(
            `${entry.token}: where 에 '파일.ts:줄' · '파일.ts#심볼' 이 없다 — ${entry.where}`,
          );
          continue;
        }
        for (const ref of refs) {
          const { file } = ref;
          // **파일당 한 번만 순회한다.** 종전엔 참조마다 `backend/src` 1,304 파일을 다시
          // 걸었고, 등록 3항목·참조 4개 중 **3개가 같은 파일**이었다
          // (`/ai-review` `review/code/2026/09/13/21_19_46` performance WARNING#1).
          // 등록이 늘어나는 방향의 설계라 배율이 함께 커진다.
          const lines = resolveSourceLines(file);
          if (lines === null) {
            broken.push(`${entry.token}: ${file} 을 유일하게 특정할 수 없다`);
            continue;
          }
          if ("symbol" in ref) {
            const problem = symbolRefProblem(lines, entry.token, ref.symbol);
            if (problem !== null) {
              broken.push(`${entry.token}: ${file}#${ref.symbol} ${problem}`);
            }
            continue;
          }
          const src = lines[ref.line - 1] ?? "";
          if (!src.includes(entry.token)) {
            broken.push(
              `${entry.token}: ${file}:${ref.line} 에 토큰이 없다 — ${src.trim().slice(0, 60)}`,
            );
          }
        }
      }
      expect(broken).toEqual([]);
    });

    it("[대조군] `symbolRefProblem` 이 없는 심볼과 토큰 없는 줄을 가른다", () => {
      const lines = ["const FOO = 1;", "export const BAR = 'x';"];
      expect(symbolRefProblem(lines, "FOO", "FOO")).toBeNull();
      expect(symbolRefProblem(lines, "FOO", "NOPE")).not.toBeNull();
      // 심볼이 토큰과 다르면 그 줄에 토큰이 있어야 한다.
      expect(symbolRefProblem(lines, "x", "BAR")).toBeNull();
      expect(symbolRefProblem(lines, "TOKEN", "BAR")).not.toBeNull();
    });

    it("[대조군] `parseWhereRefs` 가 `파일:줄·줄` 의 **모든** 위치를 낸다", () => {
      // 위 단언이 «전부» 를 본다는 주장을 파서 단에서 고정한다 — 단일 매치로 되돌리는
      // 뮤턴트가 여기서 바로 갈린다.
      expect(parseWhereRefs("a.ts:10 — 설명")).toEqual({
        refs: [{ file: "a.ts", line: 10 }],
        residue: "",
      });
      expect(parseWhereRefs("a.ts:10·20 — 설명")).toEqual({
        refs: [
          { file: "a.ts", line: 10 },
          { file: "a.ts", line: 20 },
        ],
        residue: "",
      });
      expect(parseWhereRefs("a.ts:10 · b.ts:30")).toEqual({
        refs: [
          { file: "a.ts", line: 10 },
          { file: "b.ts", line: 30 },
        ],
        residue: "",
      });
      expect(parseWhereRefs("a.ts#FOO_BAR · b.ts:30 — 설명")).toEqual({
        refs: [
          { file: "a.ts", symbol: "FOO_BAR" },
          { file: "b.ts", line: 30 },
        ],
        residue: "",
      });
      expect(parseWhereRefs("줄 번호 없는 산문").refs).toEqual([]);
      // 줄도 심볼도 없는 파일 이름만 적으면 잔여로 남는다.
      expect(parseWhereRefs("a.ts — 설명").residue).not.toBe("");
    });

    it("[대조군] 구분자를 `·` 가 아닌 것으로 적으면 **잔여로 드러난다**", () => {
      // 판별 fixture: 종전 파서는 `a.ts:10` 만 먹고 `, 20` 을 조용히 버렸고, `refs.length`
      // 는 1 이라 어떤 가드도 물지 않았다. 잔여를 함께 내면서 같은 입력이 갈린다.
      const comma = parseWhereRefs("a.ts:10, 20 — 설명");
      expect(comma.refs).toEqual([{ file: "a.ts", line: 10 }]);
      expect(comma.residue).not.toBe("");

      // 반대 방향: 정상 표기는 잔여가 없어야 한다(위 대조군이 이미 보지만, 여기서
      // «잔여 술어» 가 늘 참을 내는 vacuous 상태가 아님을 같은 it 안에서 고정한다).
      expect(parseWhereRefs("a.ts:10·20 — 설명").residue).toBe("");
    });

    it("[대조군] 등록된 항목의 `where` 는 전부 잔여가 없다", () => {
      // 위 술어가 실제 데이터에 대해 조용히 항상 참인지(=이 목록이 우연히 통과하는지)
      // 가 아니라, **오늘 등록분이 형식을 지키는지**를 본다.
      expect(
        GUIDE_NON_EMITTED_VOCABULARY.filter(
          (e) => parseWhereRefs(e.where).residue !== "",
        ).map((e) => e.token),
      ).toEqual([]);
    });

    it("등록된 항목의 `where` 는 줄 번호(`파일.ts:줄`)를 쓰지 않는다", () => {
      // 줄 번호 항목은 엔진 서비스에 줄이 더해질 때마다 따로 고쳐야 했다(NERV Task
      // `CLE-T-C0DK0Q`). 위치는 `파일.ts#심볼` 로만 적는다.
      expect(
        GUIDE_NON_EMITTED_VOCABULARY.filter((e) =>
          parseWhereRefs(e.where).refs.some((r) => "line" in r),
        ).map((e) => e.token),
      ).toEqual([]);
    });

    it(`상한 ${NON_EMITTED_VOCABULARY_CAP}건을 넘지 않는다`, () => {
      // 거울상 목록(`GUIDE_EXTERNAL_VOCABULARY`)과 강제 수준을 맞춘다 — 상한이 없으면
      // *"한 줄 더 추가"* 가 기본값이 되고, 이 목록은 **가이드가 코드 아닌 것을 코드처럼
      // 부르는 것을 막으려고** 있는데 그 반대가 된다.
      expect(GUIDE_NON_EMITTED_VOCABULARY.length).toBeLessThanOrEqual(
        NON_EMITTED_VOCABULARY_CAP,
      );
    });

    it("각 항목이 **여전히 가이드에 인용된다** (죽은 항목 누적 방지)", () => {
      // 거울상 목록의 같은 강제. 가이드 문장이 재작성돼 인용이 사라지면 항목도 지운다.
      // **판정은 두 목록이 공유한다** — 직전 라운드에서 수집기 중복을 없애면서 이쪽에
      // 같은 클래스의 중복을 새로 만들었다
      // (`review/code/2026/09/13/19_51_33` maintainability WARNING#4).
      const cited = new Set(citations.map((c) => c.token));
      expect(staleGuideEntries(GUIDE_NON_EMITTED_VOCABULARY, cited)).toEqual(
        [],
      );
    });

    it(`[vacuity] 목록이 비면 위 3강제가 전부 무의미해진다`, () => {
      expect(GUIDE_NON_EMITTED_VOCABULARY.length).toBeGreaterThan(0);
    });

    it("[회귀] `MAX_ITERATIONS_EXCEEDED` 는 **등록 때문에** 통과한다 (카탈로그 아님)", () => {
      // 예전에는 분류기의 소비자 Set 인용 때문에 접두 전용 단계에서 먼저 탈락했다. 그 인용을
      // 지웠으므로(NERV Task `CLE-T-P0W82J`) 단계별 실측이 바뀌었다:
      expect(messagePrefixes.has("MAX_ITERATIONS_EXCEEDED")).toBe(true);
      // ↓ 정확 리터럴로 인용하는 소스가 이제 없다.
      expect(quotedLiterals.has("MAX_ITERATIONS_EXCEEDED")).toBe(false);
      // ⇒ 접두 전용으로 남아 카탈로그 · 등록 검사까지 간다.
      expect(prefixOnly("MAX_ITERATIONS_EXCEEDED")).toBe(true);
      // 카탈로그 행은 «코드가 아니다» 라고 적은 안내용 행이다. 그 행으로 통과하면 거짓 통과라
      // 통과 근거는 등록이어야 한다. 카탈로그를 비워도 offender 가 아니어야 한다.
      expect(catalogCodes.has("MAX_ITERATIONS_EXCEEDED")).toBe(true);
      expect(registeredNonEmitted.has("MAX_ITERATIONS_EXCEEDED")).toBe(true);
      expect(
        computeNonEmittedOffenders(["MAX_ITERATIONS_EXCEEDED"], {
          ...sets,
          catalogCodes: new Set<string>(),
        }),
      ).toEqual([]);

      // 대조 — `CONTAINER_MISSING_EMIT` 는 소비자 인용이 없어 접두-전용으로 남고,
      // 카탈로그에도 없어 등록이 필요하다(행으로 등재하지 않기로 정했다, NERV Task
      // `CLE-T-1W44RD`). 두 토큰이 갈리는 자리가 정확히 여기다.
      expect(prefixOnly("CONTAINER_MISSING_EMIT")).toBe(true);
      expect(catalogCodes.has("CONTAINER_MISSING_EMIT")).toBe(false);
    });

    it("[한계] 카탈로그 탈출구가 구하는 이름은 **전부 등록돼 있다**", () => {
      // 전수 실측: 인용된 «접두 전용» 중 카탈로그 등재는 `MAX_ITERATIONS_EXCEEDED` 1종이다.
      // 분류기 인용을 지우면서(NERV Task `CLE-T-P0W82J`) 처음 발화했다. 그 행은 «코드가
      // 아니다» 라고 적은 안내용 행이라 그 이름은 등록으로 통과시킨다. 그 사실을 **숫자로
      // 고정**한다.
      //
      // `CONTAINER_*` 는 「6.5」 에 등재하지 않기로 정했다(2026-11-12, NERV Task
      // `CLE-T-1W44RD`). 그래도 탈출구를 남기는 이유는 `collectCatalogCodes` JSDoc 에 있다.
      //
      // **새 이름을 탈출구가 구하기 시작하면 이 단언이 RED 로 알린다.** 그 RED 는 등록을
      // 건너뛰어도 된다는 뜻이 아니다. 카탈로그 행이 정식 코드인지 보고, 아니면 그 이름을
      // `GUIDE_NON_EMITTED_VOCABULARY` 에 등록한다.
      // **정본으로 센다** — 카탈로그를 비운 집합으로 한 번 더 돌려, 그 차이가 곧
      // «탈출구가 구한 토큰» 이다. 손 계산이 아니라 판정 함수 자신의 출력 차이다.
      const withCatalog = computeNonEmittedOffenders(
        citations.map((c) => c.token),
        { ...sets, registered: new Set<string>() },
      );
      const withoutCatalog = computeNonEmittedOffenders(
        citations.map((c) => c.token),
        {
          ...sets,
          catalogCodes: new Set<string>(),
          registered: new Set<string>(),
        },
      );
      const rescuedByCatalog = withoutCatalog.filter(
        (t) => !withCatalog.includes(t),
      );
      expect(rescuedByCatalog).toEqual(["MAX_ITERATIONS_EXCEEDED"]);
      // 등록되지 않은 이름을 탈출구가 구하는 일은 없어야 한다.
      expect(rescuedByCatalog.filter((t) => !registeredNonEmitted.has(t))).toEqual(
        [],
      );
    });

    it("[대조군] 그래도 탈출구가 **작동은 한다** (합성 입력)", () => {
      // 위 단언이 «0» 인 이유가 *"필터가 깨져서"* 가 아니라 *"오늘 해당이 없어서"* 임을
      // 가른다. 합성 카탈로그로 같은 판정을 돌려 본다.
      const synthCatalog = collectCatalogCodes([
        "| `SYNTH_PREFIX_ONLY` | 없음 | 합성 카탈로그 행 |",
      ]);
      expect(synthCatalog.has("SYNTH_PREFIX_ONLY")).toBe(true);
      const synthPrefixes = collectMessagePrefixes([
        "throw new Error('SYNTH_PREFIX_ONLY: 설명');",
      ]);
      const synthQuoted = collectQuotedLiterals([
        "throw new Error('SYNTH_PREFIX_ONLY: 설명');",
      ]);
      // 접두 전용이고 — 카탈로그에 있으므로 offender 가 **아니다**.
      expect(synthPrefixes.has("SYNTH_PREFIX_ONLY")).toBe(true);
      expect(synthQuoted.has("SYNTH_PREFIX_ONLY")).toBe(false);
      expect(synthCatalog.has("SYNTH_PREFIX_ONLY")).toBe(true);
    });
  });

  it("[회귀] 혼합 백틱 스팬에만 등장하는 6종도 **검사받는다**", () => {
    // **이 6종은 이 가드의 검사를 한 번도 받은 적이 없었다.** 첫 판 `BACKTICK` 은 백틱과
    // 토큰이 **붙어 있을 때만** 매치돼, 스팬에 다른 글자가 섞이면 통째로 빠졌다
    // (`/ai-review` `review/code/2026/09/13/16_56_29` requirement CRITICAL · 직접 전수 재현).
    //
    // 베이스라인-0 은 이것을 **원리적으로 관측할 수 없다** — 인용으로 걷히지 않은 토큰은
    // 애초에 `missing` 후보가 아니기 때문이다. 그래서 이름으로 고정한다.
    //
    // 리뷰어는 5종을 들었고 전수로 다시 세니 `NODE_ENV` 가 하나 더 있었다.
    const ONLY_IN_MIXED_SPANS = [
      "ALLOW_HTTP_HOOKS", // `ALLOW_HTTP_HOOKS=1`
      "INVALID_FIELD", // `details.code='INVALID_FIELD'`
      "MAKESHOP_UNRESOLVED_PATH_PARAM", // `MAKESHOP_UNRESOLVED_PATH_PARAM: operation …`
      "NODE_ENV", // `NODE_ENV=production`
      "PARALLEL_ENGINE", // `PARALLEL_ENGINE=v1`
      "UNKNOWN_PLACEHOLDER", // `UNKNOWN_PLACEHOLDER:<field>:<placeholder>`
    ];
    const citedByBacktick = new Set(
      citations.filter((c) => c.axis === "backtick").map((c) => c.token),
    );
    expect(ONLY_IN_MIXED_SPANS.filter((t) => !citedByBacktick.has(t))).toEqual(
      [],
    );
    // 그리고 실제로 판정까지 간다 — 걷히기만 하고 기준집합 대조를 못 받으면 의미가 없다.
    expect(ONLY_IN_MIXED_SPANS.filter((t) => !basis.has(t))).toEqual([]);
  });

  // ── 허용목록 4강제 ──────────────────────────────────────────────────────────
  describe("외부 어휘 허용목록 — 은폐 수단이 되지 않도록", () => {
    it("[vacuity] 배열이 비면 아래 3강제가 **전부 무의미**해진다 — 하한을 명시한다", () => {
      // `/ai-review`(`review/code/2026/09/13/16_56_29` testing WARNING#2)가 배열을 `[]` 로
      // 비우는 뮤테이션을 걸었더니 이 describe 의 4강제 중 **상한 검사만** 살아남았다 —
      // 나머지 셋은 `for`·`filter` 라 빈 배열에서 참이다.
      //
      // 그때 그 뮤턴트가 그래도 잡힌 것은 **이 블록 덕분이 아니라** 무관한 베이스라인-0
      // 테스트가 우연히 잡아준 것이었다(`discord.mdx` 의 `MESSAGE_CREATE` 인용이
      // 허용목록에서 빠지니 RED). 코퍼스가 바뀌면 그 안전망도 같이 사라진다.
      expect(GUIDE_EXTERNAL_VOCABULARY.length).toBeGreaterThan(0);
    });

    it("각 항목이 외부 시스템과 사유를 밝힌다", () => {
      for (const entry of GUIDE_EXTERNAL_VOCABULARY) {
        expect(entry.system.trim().length).toBeGreaterThan(2);
        expect(entry.why.trim().length).toBeGreaterThan(20);
      }
    });

    it(`상한 ${EXTERNAL_VOCABULARY_CAP}건을 넘지 않는다`, () => {
      // 넘으면 "한 줄 더 추가" 가 아니라 **왜 외부 어휘가 이렇게 많은가** 를 묻게 한다.
      expect(GUIDE_EXTERNAL_VOCABULARY.length).toBeLessThanOrEqual(
        EXTERNAL_VOCABULARY_CAP,
      );
    });

    it("각 항목이 **여전히 가이드에 인용된다** (죽은 항목 누적 방지)", () => {
      const cited = new Set(citations.map((c) => c.token));
      expect(staleGuideEntries(GUIDE_EXTERNAL_VOCABULARY, cited)).toEqual([]);
    });

    it("각 항목이 **기준집합에 없다** (우리 것이 되면 항목이 강제 제거된다)", () => {
      // 이 단언이 없으면 실재하는 식별자를 허용목록에 넣어 다른 결함을 덮을 수 있다.
      const ours = GUIDE_EXTERNAL_VOCABULARY.filter((e) => basis.has(e.token));
      expect(ours.map((e) => e.token)).toEqual([]);
    });
  });

  // ── 과거 결함 재현 ──────────────────────────────────────────────────────────
  describe("이 가드를 만들게 한 과거 결함 (#1328)", () => {
    // `#1328` 이 손으로 고친 환경변수 오기. 이 가드의 **존재 이유**이므로 합성으로 고정한다.
    const BROKEN =
      '  { name: "None", type: "Auth", required: "Optional", description: "Plain-HTTP URLs are only allowed when `MCP_INSECURE_URL_ALLOWED` is enabled — otherwise calls are blocked." }';
    const FIXED = BROKEN.replace(
      "MCP_INSECURE_URL_ALLOWED",
      "MCP_ALLOW_INSECURE_URL",
    );

    it("오기를 잡는다", () => {
      const hits = scanIdentifierCitations(BROKEN);
      const tok = hits.find((h) => h.token === "MCP_INSECURE_URL_ALLOWED");
      expect(tok?.axis).toBe("backtick");
      expect(basis.has("MCP_INSECURE_URL_ALLOWED")).toBe(false);
    });

    it("정정된 이름은 통과한다", () => {
      const hits = scanIdentifierCitations(FIXED);
      expect(hits.some((h) => h.token === "MCP_ALLOW_INSECURE_URL")).toBe(true);
      expect(basis.has("MCP_ALLOW_INSECURE_URL")).toBe(true);
    });

    it("[회귀] `#1330` 의 문맥-게이팅 축이었다면 **놓쳤다**", () => {
      // 이 케이스가 이 가드가 넓어진 이유다. 누가 다시 문맥으로 좁히면 위 "오기를 잡는다"
      // 가 RED 가 되는데, **왜** RED 인지는 여기 적혀 있어야 추적된다.
      //
      // `#1330` 의 실패-문맥 게이트는 **지금 코드에 없다**(backtick 축이 대체했다). 정본이
      // 없으므로 손 사본 말고는 재현할 방법이 없어 리터럴로 둔다 — 대신 이것이 "옛 판본" 임을
      // 이름으로 못박는다.
      const REMOVED_1330_CODE_CONTEXT =
        /error\.code|error code|에러 코드|\bfail(?:s|ed|ure)?\b|실패|\berror\b|오류|timed out|시간 초과|rate limit|요청 한도|returns \d{3}/i;
      expect(REMOVED_1330_CODE_CONTEXT.test(BROKEN)).toBe(false);
    });

    it("[회귀] `field-table` 축도 이 줄을 **못 잡는다** (정본 스캐너로 확인)", () => {
      // 종전 판은 `FIELD_TABLE_NAME` 정규식을 이 파일에 **손으로 재복제**해 단언했다.
      // `/ai-review`(`review/code/2026/09/13/16_28_47` maintainability INFO#6)가 그 사본이
      // 조용히 낡을 수 있다고 지적했다 — 맞다. 그리고 이쪽 축은 `#1330` 의 문맥 게이트와
      // 달리 **정본이 살아 있다**. 사본에 이름표를 붙이는 대신 **정본을 실행**한다:
      // `UPPER_SNAKE` 정의가 바뀌면 이 단언이 함께 따라간다.
      const axes = scanIdentifierCitations(BROKEN).map((h) => h.axis);
      expect(axes).not.toContain("field-table");
      // 대조군 — 이 단언이 "스캐너가 아무것도 안 잡아서" 참이 되는 것을 막는다.
      expect(axes).toContain("backtick");
    });
  });
});

/**
 * `collectEnvDeclarations` 의 분기를 **합성 입력**으로 겨눈다.
 *
 * `/ai-review`(`review/code/2026/09/13/15_03_06`) testing WARNING: 주석 처리된 선언
 * (`#SOME_VAR=`)을 받는 `^#?` 분기가 **완전히 무검증**이었다 — 리뷰어가 `#?` 를 지우는
 * 뮤테이션을 걸었는데 19/19 가 그대로 GREEN 이었다.
 *
 * **실측으로 이유까지 확인했다**: `.env.example` 에 주석 처리된 선언이 **19건 실재**하지만
 * (`# ENABLE_SWAGGER_IN_PROD=false` 등) 그 19종이 **전부 소스에도** 있어(`process.env.X`)
 * 기준집합 합계가 바뀌지 않았다. 즉 분기는 일을 하는데 **아무도 그 일에 의존하지 않아서**
 * 죽어도 티가 안 났다. 코퍼스 의존 단언만으로는 이 분기를 영원히 못 겨눈다.
 */
describe("collectSourceTokens — 경계 대조군", () => {
  // 세 exported 함수 중 **유일하게** 합성 대조군이 없었다(`/ai-review`
  // `review/code/2026/09/13/16_04_15` testing WARNING#3). `\b` 를 지우는 뮤턴트가 26/26
  // GREEN 으로 생존했다 — 형제 둘은 라운드 2·4 에서 같은 클래스로 대조군을 얻었는데
  // 세 번째만 빠진 불균등이었다.
  it("워드 경계 안쪽의 부분 문자열은 안 센다", () => {
    // 이 방향이 위험하다 — 기준집합이 부풀면 가짜 토큰이 **우연히** 통과한다(거짓 PASS).
    expect([...collectSourceTokens(["const xMY_TOKEN = 1;"])]).toEqual([]);
    expect([...collectSourceTokens(["prefixFOO_BAR"])]).toEqual([]);
  });

  it("독립된 토큰은 센다", () => {
    expect([...collectSourceTokens(["const MY_TOKEN = 1;"])]).toEqual([
      "MY_TOKEN",
    ]);
    expect([...collectSourceTokens(["process.env.SOME_FLAG"])]).toEqual([
      "SOME_FLAG",
    ]);
  });

  it("긴 토큰은 통째로 센다 (내부 조각을 따로 세지 않는다)", () => {
    expect([...collectSourceTokens(["FOO_BAR_BAZ"])]).toEqual(["FOO_BAR_BAZ"]);
  });

  it("여러 텍스트에 걸친 중복은 한 번만", () => {
    expect([...collectSourceTokens(["A_B", "A_B", "C_D"])].sort()).toEqual([
      "A_B",
      "C_D",
    ]);
  });

  it("[비대상] 밑줄 없는 약어는 안 센다", () => {
    expect([
      ...collectSourceTokens(["const LLM = 1; const HTTP = 2;"]),
    ]).toEqual([]);
  });
});

describe("resolveSourceLines — 유일성 가드", () => {
  // `/ai-review`(`review/code/2026/09/13/21_41_23` testing WARNING#2): 라운드 6 이 넣은
  // 캐시의 `found.length === 1` 가드에 **판별 fixture 가 없었다** — 리뷰어가 `>= 1` 로
  // 바꾸는 뮤테이션으로 76/76 GREEN 생존을 관측했다.
  //
  // 내가 라운드 6 에 돌린 뮤턴트는 *"파일명을 없는 것으로"*(0건 분기)였고, **2건 이상**
  // 분기는 겨누지 못했다. 이 파일이 네 번째로 밟는 «헬퍼 테스트 ≠ 호출부 테스트» 다.
  //
  // 다중 매치는 가상이 아니다 — 탐색 루트(`SOURCE_ROOTS` = `backend/src ∪ packages`)에
  // `index.ts` 가 **55개** 있다(실측. 루트를 통일하기 전 `backend/src` 만일 때는 46개였다 —
  // 숫자는 **주어와 함께** 적는다). 등록이 늘어 그런 basename 을 가리키면 **조용히 엉뚱한
  // 파일**을 읽게 된다.
  it("[0건] 없는 basename 은 null", () => {
    expect(resolveSourceLines("definitely-not-a-real-file.ts")).toBeNull();
  });

  it("[2건 이상] 다중 매치도 null — 아무거나 고르지 않는다", () => {
    expect(resolveSourceLines("index.ts")).toBeNull();
  });

  it("[1건] 유일하면 줄 배열을 준다 (대조군)", () => {
    const lines = resolveSourceLines("execution-engine.service.ts");
    expect(lines).not.toBeNull();
    expect(lines!.length).toBeGreaterThan(1000);
  });

  it("[루트 통일] `packages` 에만 있는 파일도 특정된다 — 거짓 실패 방지", () => {
    // 이 단언이 무는 것은 **`SOURCE_ROOTS` 에 `packages` 가 들어 있는가** 다. 합성
    // fixture 로는 쓸 수 없다 — 주장 자체가 «실제 저장소 배치» 에 관한 것이다.
    // 대신 파일명을 박지 않고 **매 실행 도출**해 리팩터에 견디게 하고, 도출이 0건이면
    // 먼저 터지게 해 vacuous 를 막는다(오늘 실측 32건).
    const inBackend = new Set(
      walkTree(root, ["codebase/backend/src"], {
        skipDir: skipBuildDirs,
        includeFile: (n) => n.endsWith(".ts"),
      }).map((f) => path.basename(f.absPath)),
    );
    const counts = new Map<string, number>();
    for (const f of walkTree(root, ["codebase/packages"], {
      skipDir: skipBuildDirs,
      includeFile: (n) => n.endsWith(".ts"),
    })) {
      const base = path.basename(f.absPath);
      counts.set(base, (counts.get(base) ?? 0) + 1);
    }
    const onlyInPackages = [...counts]
      .filter(([base, n]) => n === 1 && !inBackend.has(base))
      .map(([base]) => base)
      .sort();

    expect(onlyInPackages.length).toBeGreaterThan(0); // 도출 실패 = vacuous
    expect(resolveSourceLines(onlyInPackages[0])).not.toBeNull();
  });
});

describe("computeNonEmittedOffenders — 네 항이 각각 무는가", () => {
  // **정본으로 합치는 것만으로는 부족했다.** 리뷰어가 카탈로그 필터 한 줄을 지워
  // 71/71 GREEN 을 관측했고(`review/code/2026/09/13/20_57_13` testing WARNING#1),
  // 제안대로 판정을 정본 하나로 모은 뒤 **같은 뮤턴트를 다시 걸었더니 여전히 생존**했다.
  //
  // 이유는 테스트 구조가 아니라 **데이터**다 — 그 필터는 오늘 실코퍼스에서 **한 번도
  // 발화하지 않는다**(«접두 전용 ∩ 카탈로그» = 공집합, 라운드 1 실측). 즉 실코퍼스로는
  // 어떤 테스트도 그 뮤턴트를 잡을 수 없다. **합성 입력만이 두 판정을 가른다.**
  const T = "SYNTH_TOKEN";
  const base = {
    messagePrefixes: new Set([T]),
    quotedLiterals: new Set<string>(),
    catalogCodes: new Set<string>(),
    registered: new Set<string>(),
  };

  it("접두 전용 + 카탈로그 없음 + 미등록 → offender", () => {
    expect(computeNonEmittedOffenders([T], base)).toEqual([T]);
  });

  it("[카탈로그 항] 카탈로그에 있으면 offender 가 아니다", () => {
    // 이 케이스가 **카탈로그 필터를 지우는 뮤턴트와 갈리는 유일한 값**이다.
    expect(
      computeNonEmittedOffenders([T], { ...base, catalogCodes: new Set([T]) }),
    ).toEqual([]);
  });

  it("[등록 항] 등록돼 있으면 offender 가 아니다", () => {
    expect(
      computeNonEmittedOffenders([T], { ...base, registered: new Set([T]) }),
    ).toEqual([]);
  });

  it("[접두-전용 항] 토큰-단독 리터럴이 있으면 offender 가 아니다", () => {
    expect(
      computeNonEmittedOffenders([T], {
        ...base,
        quotedLiterals: new Set([T]),
      }),
    ).toEqual([]);
  });

  it("[인용 항] 인용되지 않은 토큰은 애초에 후보가 아니다", () => {
    expect(computeNonEmittedOffenders([], base)).toEqual([]);
  });
});

describe("staleGuideEntries — 판별 대조군", () => {
  // `/ai-review`(`review/code/2026/09/13/20_13_13` testing WARNING#2): 이 헬퍼는 두
  // 호출부 모두 실코퍼스 베이스라인-0(`toEqual([])`)으로만 검증돼, **필터 방향이 뒤집혀도**
  // 목록이 커지기 전까지는 우연히만 잡힌다. 같은 파일이 다른 신규 함수 전부에 적용한
  // 규율(«두 판정이 갈리는 값을 고정») 을 이 1줄 함수만 비켜 갔다.
  it("인용되지 않은 항목을 낸다", () => {
    expect(
      staleGuideEntries([{ token: "NOT_CITED" }], new Set(["OTHER"])),
    ).toEqual(["NOT_CITED"]);
  });

  it("인용된 항목은 내지 않는다", () => {
    expect(staleGuideEntries([{ token: "CITED" }], new Set(["CITED"]))).toEqual(
      [],
    );
  });

  it("[경계] 빈 목록은 빈 결과 — 단언이 vacuous 해지는 자리", () => {
    // 두 호출부가 `toEqual([])` 를 쓰므로, 목록이 비면 통과한다. 그 자리는 각 목록의
    // **상한·하한 강제**가 따로 막는다(`…_CAP` · `length > 0`).
    expect(staleGuideEntries([], new Set(["ANY"]))).toEqual([]);
  });
});

describe("isMessagePrefixOnly — 진리표 대조군", () => {
  // `/ai-review`(`review/code/2026/09/13/19_51_33` testing WARNING#3): 이 술어가 테스트
  // 파일 안의 지역 클로저라 **진리표를 직접 겨눌 수 없었다**. AND 항을 지우는 뮤턴트는
  // RED 를 내지만 *"offender 8종 폭증"* 이라는 뭉툭한 진단이고, `(F,T)`·`(F,F)` 는
  // 실제 코퍼스에 없어 **어떤 테스트도 관측하지 않았다**.
  const P = (p: string[], q: string[]) => (t: string) =>
    isMessagePrefixOnly(t, new Set(p), new Set(q));

  it("(접두 O, 리터럴 X) → true — 접두 전용", () => {
    expect(P(["A_ONE"], [])("A_ONE")).toBe(true);
  });

  it("(접두 O, 리터럴 O) → false — 소비자·분류기가 인용한다", () => {
    // 분류기 인용을 지우기 전(NERV Task `CLE-T-P0W82J`)의 `MAX_ITERATIONS_EXCEEDED` 가 이 칸이었다.
    expect(P(["A_ONE"], ["A_ONE"])("A_ONE")).toBe(false);
  });

  it("(접두 X, 리터럴 O) → false — 평범한 발행 코드", () => {
    expect(P([], ["A_ONE"])("A_ONE")).toBe(false);
  });

  it("(접두 X, 리터럴 X) → false — 이 축의 대상이 아니다", () => {
    expect(P([], [])("A_ONE")).toBe(false);
  });
});

/**
 * 발행 축 수집기 3종의 **합성 경계 대조군**.
 *
 * `/ai-review`(`review/code/2026/09/13/19_23_22` testing WARNING#5): 형제 함수
 * (`collectSourceTokens`·`collectEnvDeclarations`)에는 손으로 짠 대조군이 있는데
 * **신규 3종만 없었다** — 실제 코퍼스 통계와 이름-하나짜리 회귀에만 의존했다.
 * 각 제약마다 **두 판정이 갈리는 값**을 고정한다.
 */
describe("발행 축 수집기 — 경계 대조군", () => {
  describe("collectQuotedLiterals — 따옴표가 토큰만 감쌀 때", () => {
    it("세 따옴표 형태를 모두 받는다", () => {
      expect([...collectQuotedLiterals(["a 'A_ONE' b"])]).toEqual(["A_ONE"]);
      expect([...collectQuotedLiterals(['a "B_TWO" b'])]).toEqual(["B_TWO"]);
      expect([...collectQuotedLiterals(["a `C_THREE` b"])]).toEqual([
        "C_THREE",
      ]);
    });

    it("[경계] 여닫이 따옴표가 **다르면** 안 받는다 (역참조)", () => {
      // 역참조를 빼는 뮤턴트가 이 값에서만 갈린다 — 같은 따옴표 케이스는 안 갈린다.
      expect([...collectQuotedLiterals(["a 'D_FOUR\" b"])]).toEqual([]);
    });

    it("[비대상] 따옴표 안에 토큰 **외의 글자**가 있으면 안 받는다", () => {
      // 이것이 «접두» 와 «리터럴» 을 가르는 자리다.
      expect([
        ...collectQuotedLiterals(["throw new Error('E_FIVE: 설명')"]),
      ]).toEqual([]);
      expect([...collectQuotedLiterals(["'F_SIX '"])]).toEqual([]);
    });

    it("[비대상] 따옴표가 아예 없으면 안 받는다", () => {
      expect([...collectQuotedLiterals(["bare G_SEVEN token"])]).toEqual([]);
    });
  });

  describe("collectMessagePrefixes — 여는 따옴표 직후 + `:` + 공백", () => {
    it("작은따옴표·템플릿 리터럴 둘 다 받는다 (코퍼스가 둘을 섞어 쓴다)", () => {
      expect([...collectMessagePrefixes(["new Error('H_ONE: 설명')"])]).toEqual(
        ["H_ONE"],
      );
      expect([...collectMessagePrefixes(["new Error(`I_TWO: ${x}`)"])]).toEqual(
        ["I_TWO"],
      );
    });

    it("[경계] `:` 가 없으면 접두가 아니다", () => {
      expect([
        ...collectMessagePrefixes(["new Error('J_THREE 설명')"]),
      ]).toEqual([]);
    });

    it("[경계] `:` 뒤에 공백이 없으면 접두가 아니다", () => {
      // `'K_FOUR:값'` 은 접두 서술이 아니라 값 표기다 — 두 판정이 갈리는 값.
      expect([...collectMessagePrefixes(["'K_FOUR:값'"])]).toEqual([]);
    });

    it("[경계] 여는 따옴표 **직후**여야 한다", () => {
      // 문장 중간의 `… L_FIVE: …` 는 접두가 아니다.
      expect([...collectMessagePrefixes(["'prefix L_FIVE: 설명'"])]).toEqual(
        [],
      );
    });
  });

  describe("collectCatalogCodes — 백틱만", () => {
    it("백틱 인용을 받는다", () => {
      expect([...collectCatalogCodes(["| `M_ONE` | 없음 | 설명 |"])]).toEqual([
        "M_ONE",
      ]);
    });

    it("[비대상] 따옴표는 카탈로그 인용이 아니다", () => {
      // spec 마크다운의 코드 표기는 백틱이다 — 따옴표까지 받으면 산문 예시가 섞인다.
      expect([...collectCatalogCodes(["'N_TWO' 는 예시"])]).toEqual([]);
      expect([...collectCatalogCodes(['"O_THREE" 는 예시'])]).toEqual([]);
    });

    it("[비대상] 백틱 없는 맨 토큰은 안 받는다", () => {
      expect([...collectCatalogCodes(["P_FOUR 는 맨 토큰"])]).toEqual([]);
    });
  });

  it("[공용] `collectMatches` 가 여러 텍스트의 중복을 한 번만 센다", () => {
    expect([
      ...collectQuotedLiterals(["'Q_ONE'", "'Q_ONE'", "'R_TWO'"]),
    ]).toEqual(["Q_ONE", "R_TWO"]);
  });
});

describe("matchTokens — 매치를 꺼내는 한 곳", () => {
  it("`matchTokens` 는 정규식의 `lastIndex` 에 기대지 않는다", () => {
    // 손으로 쓴 `exec` 루프와 맨 `matchAll` 은 `lastIndex` 가 남아 있으면 그 위치부터 찾아
    // 앞 매치를 놓친다. 앞 호출이 끝까지 돌면 `exec` 가 null 에서 스스로 0 으로 되돌리므로,
    // 리셋 줄만 지워서는 이 차이가 드러나지 않는다. 그래서 `lastIndex` 를 직접 옮겨 놓고 본다.
    const rx = new RegExp("(?<token>[A-Z]+_[A-Z]+)", "g");
    const text = "A_ONE B_TWO C_THREE";
    rx.lastIndex = text.indexOf("C_THREE");
    expect(matchTokens(text, rx)).toEqual(["A_ONE", "B_TWO", "C_THREE"]);
    // 모듈 상수를 공유해도 호출부 상태가 바뀌지 않는다.
    expect(rx.lastIndex).toBe(text.indexOf("C_THREE"));
  });

  it("같은 정규식으로 두 텍스트를 이어 걸어도 두 번째의 앞 매치를 놓치지 않는다", () => {
    const rx = new RegExp("(?<token>[A-Z]+_[A-Z]+)", "g");
    expect(matchTokens("X_ONE Y_TWO", rx)).toEqual(["X_ONE", "Y_TWO"]);
    expect(matchTokens("Z_ONE", rx)).toEqual(["Z_ONE"]);
  });

  it("이름 붙은 그룹 `token` 이 없는 정규식은 조용히 넘기지 않고 throw 한다", () => {
    // 그룹 번호를 정수로 넘기던 때는 그룹이 어긋나면 `undefined` 가 `Set` 에 섞였다.
    expect(() => matchTokens("A_ONE", /([A-Z]+_[A-Z]+)/g)).toThrow(/token/);
  });
});

describe("collectEnvDeclarations — 분기별 대조군", () => {
  it("주석 처리된 선언을 받는다 (`#VAR=` · `# VAR=`)", () => {
    const got = collectEnvDeclarations(
      ["#ENABLE_SWAGGER_IN_PROD=false\n# CORS_ORIGINS=https://a.example\n"],
      [],
    );
    expect([...got].sort()).toEqual(["CORS_ORIGINS", "ENABLE_SWAGGER_IN_PROD"]);
  });

  it("주석 없는 선언도 받는다", () => {
    const got = collectEnvDeclarations(["LLM_STUB_MODE=false\n"], []);
    expect([...got]).toEqual(["LLM_STUB_MODE"]);
  });

  it("compose 는 **들여쓴 키**만 받는다 (최상위 키는 env 가 아니다)", () => {
    // **판별 fixture 는 두 판정이 갈리는 값이어야 한다.** 첫 판본은 들여쓴 키만 넣어서
    // `^\\s+` 를 `^\\s*` 로 바꾸는 뮤턴트가 **생존**했다 — 실제 compose 의 최상위 키는
    // 소문자 서비스명이라 `UPPER_SNAKE` 에 애초에 안 걸리기 때문이다. 최상위 UPPER_SNAKE
    // 줄을 함께 넣어야 그 제약이 관측된다.
    const got = collectEnvDeclarations(
      [],
      [
        "NOT_AN_ENV_KEY: top-level\n" +
          "services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: secret\n",
      ],
    );
    expect([...got]).toEqual(["POSTGRES_PASSWORD"]);
  });

  it("[비대상] 값만 있고 이름이 소문자면 안 받는다", () => {
    expect([...collectEnvDeclarations(["lower_case=1\n"], [])]).toEqual([]);
  });

  it("[한계] compose 리스트 스타일(`- KEY=value`)은 **오늘 안 받는다**", () => {
    // `/ai-review`(`review/code/2026/09/13/16_28_47` requirement·testing INFO#2)가
    // "지원도 없고 그것을 겨냥한 테스트도 없다" 고 지적했다. 전제를 직접 셌다 —
    // 저장소 compose 두 파일에 리스트 스타일 **0건**, 매핑 스타일 66건.
    //
    // **넓히지 않고 미지원을 고정하는 쪽**을 택했다. 이 갭은 fail-closed 다 — 리스트
    // 스타일이 생기면 그 변수가 기준집합에서 빠져 가이드 인용이 RED 가 난다(거짓 경보).
    // 반대로 정규식을 넓히면 기준집합이 부풀어 **거짓 PASS** 방향으로 간다.
    //
    // 이 단언이 RED 로 뒤집히는 날은 누가 리스트 스타일 지원을 넣은 날이고, 그때
    // 스캐너 JSDoc 의 "매핑 스타일만" 서술도 함께 고쳐야 한다는 신호가 된다.
    const listStyle =
      "services:\n  api:\n    environment:\n      - LIST_STYLE_VAR=1\n";
    expect([...collectEnvDeclarations([], [listStyle])]).toEqual([]);
    // 대조군 — 같은 이름을 매핑 스타일로 쓰면 받는다(두 판정이 갈리는 값).
    const mapStyle =
      "services:\n  api:\n    environment:\n      LIST_STYLE_VAR: 1\n";
    expect([...collectEnvDeclarations([], [mapStyle])]).toEqual([
      "LIST_STYLE_VAR",
    ]);
  });

  it("실제 `.env.example` 에도 주석 처리된 선언이 있다 (분기가 죽은 코드가 아니다)", () => {
    // 합성 단언만 있으면 "분기는 살아 있지만 코퍼스엔 없다" 를 구분 못 한다.
    const commented = envExampleTexts
      .flatMap((t) => t.split("\n"))
      .filter((l) => /^#\s*[A-Z][A-Z0-9_]+=/.test(l));
    expect(commented.length).toBeGreaterThan(5); // 실측 19건
  });
});

/**
 * 스캐너의 판정 축을 **합성 입력**으로 겨눈다.
 *
 * 위 baseline-0 은 저장소가 지금 깨끗하다는 사실만 말한다 — 스캐너를 `return []` 로 바꿔도
 * 초록이다. 각 축이 무엇을 집고 무엇을 **일부러 놓치는지**는 여기서만 관측된다.
 */
describe("scanIdentifierCitations — 축별 대조군", () => {
  const tokens = (mdx: string): string[] =>
    scanIdentifierCitations(mdx).map((c) => `${c.axis}:${c.token}`);

  it("축 1 — FieldTable 의 name 을 집는다", () => {
    expect(
      tokens(
        '<FieldTable rows={[\n  { name: "MADE_UP_CODE", type: "x" }\n]} />',
      ),
    ).toEqual(["field-table:MADE_UP_CODE"]);
  });

  it("축 1 — 소문자 필드명은 식별자가 아니다", () => {
    expect(tokens('{ name: "max_tokens", type: "integer" }')).toEqual([]);
  });

  it("축 1 — `name` 이 **첫 키가 아니어도** 집는다 (라운드 7 WARNING#1)", () => {
    // 첫 판은 `\\{\\s*name:` 이라 키 순서가 다르면 **조용히 빠졌다**(fail-open). 오늘
    // 코퍼스의 `<FieldTable>` 행 242개가 전부 `name` 첫 키라 관측되지 않던 갭이다.
    expect(tokens('{ type: "x", name: "ORDER_FREE_CODE" }')).toEqual([
      "field-table:ORDER_FREE_CODE",
    ]);
    // 대조군 — `[^}]` 이므로 **객체 경계를 넘지 않는다**. 앞 객체의 여닫이를 지나
    // 뒤 객체의 `name` 을 끌어오면 줄 단위 판정이 무너진다.
    expect(tokens('{ type: "x" } { name: "SECOND_OBJ_CODE" }')).toEqual([
      "field-table:SECOND_OBJ_CODE",
    ]);
  });

  it("[경계] 축 1 은 줄 단위라 여러 줄로 쪼갠 행은 놓친다", () => {
    // **놓치는 것을 단언한다** — 한계가 코드에 없으면 다음 사람이 "왜 안 걸렸지" 를 추적한다.
    const split = '{\n  name: "MADE_UP_CODE",\n  type: "x"\n}';
    expect(tokens(split)).toEqual([]);
  });

  it("축 2 — 봉투 예시의 code 값을 집는다 (따옴표 유무 무관)", () => {
    expect(tokens('    "code": "MADE_UP_CODE",')).toEqual([
      "code-field:MADE_UP_CODE",
    ]);
    expect(tokens('{ error: { code: "MADE_UP_CODE", message: "…" } }')).toEqual(
      ["code-field:MADE_UP_CODE"],
    );
  });

  it("[비대상] `code` 로 끝나는 다른 키는 안 집는다", () => {
    // **리뷰어가 든 예시는 틀렸고 우려는 맞았다.** `"statusCode"` 는 camelCase 대문자 `C`
    // 라 원래부터 안 걸린다(실측). 실제로 걸리던 형태는 **전부 소문자**로 `code` 로 끝나는
    // 키다 — 그래서 fixture 를 `mycode` 로 짠다. 틀린 예시로 등재했다면 다음 사람이
    // `statusCode` 를 넣어 보고 "안 걸리네" 하며 진짜 갭을 오탐으로 닫았을 것이다.
    expect(tokens('{ "mycode": "NOT_A_CODE_FIELD" }')).toEqual([]);
    expect(tokens('{ "statusCode": "ALSO_NOT" }')).toEqual([]);
    // **스네이크케이스는 첫 경계 판(`(?<![A-Za-z])`)을 통과했다** — `_` 가 `[A-Za-z]` 가
    // 아니기 때문이다. 그때 주석은 "위험한 형태는 전부 소문자 `code` 접미" 라고 단정했는데
    // 고친 범위보다 넓은 주장이었다. `(?<!\w)` 로 넓히고 이 두 줄로 고정한다.
    expect(tokens('{ "error_code": "SNAKE_ONE" }')).toEqual([]);
    expect(tokens('{ "http_code": "SNAKE_TWO" }')).toEqual([]);
    // 대조군 — 정확히 `code` 인 키는 집는다(두 판정이 갈리는 값).
    expect(tokens('{ "code": "REAL_ONE" }')).toEqual(["code-field:REAL_ONE"]);
    expect(tokens('{ error: { code: "BARE_FORM" } }')).toEqual([
      "code-field:BARE_FORM",
    ]);
  });

  it("[설계] 하이픈 키(`x-code`)는 **의도적으로** 집는다 — 좁히지 말 것", () => {
    // `/ai-review`(`review/code/2026/09/13/16_28_47` requirement INFO#1)가 축 라벨
    // 오분류로 지적하며 경계를 `(?<![\w-])` 로 좁히자고 제안했다. **좁히는 쪽이 틀렸다.**
    //
    // 이 가드에서 과매치는 **fail-closed** 다 — 토큰이 `basis` 대조를 더 받을 뿐이다.
    // 좁히면 그 토큰이 검사 자체를 안 받아 **거짓 PASS** 방향으로 간다. 게다가 HTTP 헤더
    // 예시의 `x-code` 는 진짜 식별자를 담으므로 검사 대상인 것이 맞다.
    //
    // 이 대조군이 없으면 다음 사람이 INFO#1 을 "미완의 경계" 로 읽고 좁힌다 — 그리고
    // 스위트는 **GREEN 인 채로** 구멍이 난다. 그래서 결정을 여기 못박는다.
    expect(tokens('{ "x-code": "HYPHEN_ONE" }')).toEqual([
      "code-field:HYPHEN_ONE",
    ]);
    expect(tokens('{ "status-code": "HYPHEN_TWO" }')).toEqual([
      "code-field:HYPHEN_TWO",
    ]);
  });

  it("축 3 — 백틱 토큰을 **문맥과 무관하게** 집는다", () => {
    // `#1330` 은 여기에 실패-문맥 게이팅이 있었고 그래서 과거 결함을 놓쳤다.
    expect(tokens("환경변수 `SOME_ENV_FLAG` 로 켜요.")).toEqual([
      "backtick:SOME_ENV_FLAG",
    ]);
    expect(
      tokens("- 4xx → `output.error.code` 가 `MADE_UP_CODE` 로 채워져요."),
    ).toEqual(["backtick:MADE_UP_CODE"]);
  });

  it("축 3 — 실패 설명 셀의 괄호 인용도 집는다", () => {
    const row =
      "| `executionFailedTimeout` | Processing timed out (`HTTP_TIMEOUT` / `LLM_TIMEOUT`) | no |";
    expect(tokens(row)).toEqual([
      "backtick:HTTP_TIMEOUT",
      "backtick:LLM_TIMEOUT",
    ]);
  });

  it("축 3 — 스팬에 **다른 글자가 섞여도** 집는다 (라운드 7 CRITICAL)", () => {
    // 첫 판은 `` /`(UPPER_SNAKE)`/ `` 라 백틱과 토큰이 **붙어 있어야** 매치됐다. 그런데
    // 주석은 *"**모든** 백틱 UPPER_SNAKE"* 라고 썼다 — 문서한 보장이 구현보다 넓었다.
    // 아래 네 형태는 실제 코퍼스에 반복 등장하고 **전부 미탐지**였다(직접 전수 재현).
    expect(tokens("`413 PUBLIC_WEBHOOK_BODY_TOO_LARGE`")).toEqual([
      "backtick:PUBLIC_WEBHOOK_BODY_TOO_LARGE",
    ]);
    expect(tokens("`PARALLEL_ENGINE=v1`")).toEqual([
      "backtick:PARALLEL_ENGINE",
    ]);
    expect(tokens("`details.code='UNKNOWN_PLACEHOLDER'`")).toEqual([
      "backtick:UNKNOWN_PLACEHOLDER",
    ]);
    expect(tokens("`INVALID_FIELD: 설명문`")).toEqual([
      "backtick:INVALID_FIELD",
    ]);
    // 한 스팬에 둘 이상이면 둘 다 — 스팬을 끊고 «안» 을 훑는다는 것이 관측되는 값.
    expect(tokens("`A_ONE and B_TWO`")).toEqual([
      "backtick:A_ONE",
      "backtick:B_TWO",
    ]);
  });

  it("[경계] 스팬 안쪽에도 워드 경계가 걸린다", () => {
    // **판별 fixture 를 한 번 잘못 골랐다.** 처음엔 `` `PREFIX_ONEMORE` `` 을 썼는데
    // `\\b` 를 빼는 뮤턴트에서 **생존**했다 — `UPPER_SNAKE` 가 greedy 라 경계가 없어도
    // 토큰 전체를 한 번에 먹어 결과가 같기 때문이다. 두 판정이 갈리는 값은 **접두사가
    // 붙은** 형태다:
    //
    // | 입력 | `\\b` 있음 | `\\b` 없음 |
    // |---|---|---|
    // | `` `PREFIX_ONEMORE` `` | `PREFIX_ONEMORE` | `PREFIX_ONEMORE` ← 안 갈린다 |
    // | `` `camelPREFIX_ONE` `` | **없음** | `PREFIX_ONE` ← 갈린다 |
    //
    // 경계를 빼면 이렇게 **식별자가 아닌 자리에서 토큰을 오려내** 인용으로 세고,
    // 그 조각은 기준집합에 없으니 **거짓 RED** 가 난다.
    expect(tokens("`camelPREFIX_ONE`")).toEqual([]);
    // 대조군 — 독립된 토큰은 그대로 집는다.
    expect(tokens("`PREFIX_ONEMORE`")).toEqual(["backtick:PREFIX_ONEMORE"]);
  });

  it("[비대상] 밑줄 없는 대문자 약어는 안 집는다", () => {
    // `UPPER_SNAKE` 가 **밑줄을 최소 하나** 요구하는 설계 결정을 고정한다. 주석에만 적혀
    // 있고 어떤 테스트도 겨누지 않아, `(?:_[A-Z0-9]+)+` 의 `+`→`*` 뮤턴트가 **생존**했다
    // (`/ai-review` `review/code/2026/09/13/15_24_12` testing WARNING#1 · 내가 직접 재현).
    //
    // 약어를 집기 시작하면 가이드의 `LLM`·`HTTP`·`API` 같은 낱말이 전부 후보가 되고,
    // 그것들은 기준집합에 있을 수도 없을 수도 있어 **베이스라인이 통제 불능**이 된다.
    expect(tokens("모델은 `LLM` 이고 전송은 `HTTP` 예요.")).toEqual([]);
    // 대조군 — 밑줄이 하나라도 있으면 집는다(두 판정이 갈리는 값이어야 제약이 관측된다).
    expect(tokens("`LLM_TIMEOUT` 은 집는다.")).toEqual([
      "backtick:LLM_TIMEOUT",
    ]);
  });

  it("[비대상] 백틱 없는 산문 토큰은 안 집는다", () => {
    // 백틱은 "이건 식별자다" 라는 **작성자의 표시**다. 그게 없으면 일반 대문자 낱말과
    // 구분할 수 없어 오탐이 폭증한다.
    expect(tokens("This is ALL_CAPS but not in backticks.")).toEqual([]);
  });
});
