import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeAll } from "vitest";
import {
  WARNING_KO,
  NODE_LABEL_KO,
  NODE_DESCRIPTION_KO,
  ERROR_KO,
  GRAPH_WARNING_KO,
  translateGraphWarning,
  translateBackendError,
  translateNodeError,
  DOCUMENT_ERROR_KO,
  translateDocumentError,
} from "../backend-labels";
import {
  GRAPH_WARNING_RULES_BY_TYPE,
  UNESCAPABLE_CYCLE_RULE_ID,
} from "@workflow/graph-warning-rules";
import { BACKEND_ONLY_GRAPH_WARNING_RULE_IDS } from "@/lib/stores/backend-graph-warnings";
import {
  backendSopToolSourceAvailable,
  readBackendSopToolCodeKeys,
  readBackendSopToolCodes,
} from "./sop-tool-codes-source";

/**
 * Backend ↔ frontend i18n parity guard.
 *
 * 영문 SoT 원칙: backend `*.schema.ts` 의 NodeComponentMetadata 가 발행하는
 * 사용자 가시 문자열(node label, description, warningRules[].message) 의
 * 영문 값은 모두 frontend `backend-labels.ts` 의 한국어 매핑 테이블에 등록돼
 * 있어야 한다. 누락 시 ko 로케일에서 영문이 그대로 노출되는 사후 보정 PR
 * 패턴(예: PR #57, cbffad22 backend warningRules ko 매핑)을 차단.
 *
 * spec/conventions/i18n-userguide.md Principle 3 의 결정적 가드.
 *
 * 한계 — 본 가드는 schema 파일을 정규식으로 정적 파싱한다. 다음 형태는 미커버:
 * - 동적으로 생성된 message (`message: \`${prefix} ...\``, 변수에서 가져온 값)
 * - import 해온 message 상수 (다른 파일에서 정의된 string)
 * - validateConfig 의 imperative 반환 (런타임 평가 필요)
 *
 * 후속 과제: ts-morph 또는 TypeScript compiler API 기반 정적 분석으로 대체.
 */

// __dirname = codebase/frontend/src/lib/i18n/__tests__
// 6 hops back lands at the repo root (commit 33521233 의 codebase/ wrapper 반영).
const repoRoot = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
);
const backendNodesRoot = path.resolve(
  repoRoot,
  "codebase",
  "backend",
  "src",
  "nodes",
);

// 격리·CI 환경에서 backend 가 부재할 수 있으므로 fs 존재 시에만 검증.
const hasBackend = fs.existsSync(backendNodesRoot);

/**
 * `nodes/<cat>/<name>/<...>.schema.ts` 만 수집. nodes-coverage.test.ts 와
 * 동일한 수집 범위 (`_` prefix 디렉토리, `core/` 인프라 제외) 를 강제해
 * 두 가드의 검증 대상이 일관되도록 한다.
 */
function walkSchemaFiles(dir: string, isTop = true): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith("_")) continue;
      if (isTop && entry.name === "core") continue;
      const full = path.join(dir, entry.name);
      out.push(...walkSchemaFiles(full, false));
    } else if (entry.isFile() && entry.name.endsWith(".schema.ts")) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

/**
 * `warningRules: [ { ..., message: '...' }, ... ]` 블록을 찾아 message 리터럴을
 * 모두 추출한다. validateConfig 의 imperative 반환은 정적 추출이 어려워 별도
 * 가드로 분리 (Principle 3 의 후속 보강 후보).
 */
function extractWarningMessages(source: string): string[] {
  const out = new Set<string>();
  const startRe = /\bwarningRules\s*:\s*\[/g;
  let m: RegExpExecArray | null;
  while ((m = startRe.exec(source)) !== null) {
    const arrayStart = m.index + m[0].length;
    let depth = 1;
    let i = arrayStart;
    while (i < source.length && depth > 0) {
      const c = source[i];
      if (c === "[") depth++;
      else if (c === "]") depth--;
      i++;
    }
    const block = source.slice(arrayStart, i - 1);
    const msgRe = /\bmessage\s*:\s*(['"`])((?:\\.|(?!\1).)*)\1/g;
    let mm: RegExpExecArray | null;
    while ((mm = msgRe.exec(block)) !== null) {
      out.add(unescape(mm[2]));
    }
  }
  return [...out];
}

/**
 * `<name>NodeMetadata: NodeComponentMetadata = { ... }` 블록 안의 **최상위 깊이**
 * `label: '...'` / `description: '...'` 만 추출한다. zod meta({ ui: { label: ... } })
 * 같은 nested label 은 (field label 이지 node label 이 아니므로) 의도적으로 제외.
 */
function extractNodeMetadataTopFields(source: string): {
  labels: string[];
  descriptions: string[];
} {
  const labels = new Set<string>();
  const descriptions = new Set<string>();
  const startRe = /\bNodeMetadata\s*:\s*NodeComponentMetadata\s*=\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = startRe.exec(source)) !== null) {
    const objStart = m.index + m[0].length;
    let depth = 1;
    let i = objStart;
    while (i < source.length && depth > 0) {
      const c = source[i];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      i++;
    }
    const block = source.slice(objStart, i - 1);
    const top = collectTopLevelStringFields(block);
    if (top.label !== undefined) labels.add(top.label);
    if (top.description !== undefined) descriptions.add(top.description);
  }
  return { labels: [...labels], descriptions: [...descriptions] };
}

/**
 * 객체 본문에서 **최상위 깊이** 의 `<key>: '<value>'` 쌍만 모은다. 중첩 객체·
 * 배열·괄호식·문자열 리터럴·주석을 모두 건너뛰는 단순 상태 기계.
 *
 * 한계 — 정규식 기반이라 다음은 미커버:
 * - 동적 키 (`[symbol]: '...'`)
 * - template literal 안의 `${...}` 표현식이 backtick 종료로 오인될 수 있음 (skipString 한계)
 * - getter/setter, 구조분해 할당
 *
 * NodeComponentMetadata 의 단순 `key: 'string'` 패턴에 한정해 사용한다.
 */
function collectTopLevelStringFields(block: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let depth = 0;
  let i = 0;
  while (i < block.length) {
    const c = block[i];
    if (c === "{" || c === "[" || c === "(") {
      depth++;
      i++;
      continue;
    }
    if (c === "}" || c === "]" || c === ")") {
      depth--;
      i++;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      i = skipString(block, i);
      continue;
    }
    if (c === "/" && block[i + 1] === "/") {
      while (i < block.length && block[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && block[i + 1] === "*") {
      i += 2;
      while (i < block.length && !(block[i] === "*" && block[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (depth === 0) {
      const rest = block.slice(i);
      const fm = rest.match(
        /^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(['"`])((?:\\.|(?!\2).)*)\2/,
      );
      if (fm) {
        fields[fm[1]] = unescapeString(fm[3]);
        i += fm[0].length;
        continue;
      }
    }
    i++;
  }
  return fields;
}

/**
 * 인용부호로 시작하는 문자열 리터럴을 건너뛰고 종료 위치를 반환.
 *
 * 한계 — backtick (`` ` ``) 문자열 안의 `${...}` interpolation 을 처리하지
 * 않으므로 표현식 안의 중첩 문자열·끝 backtick 이 잘못 매칭될 수 있다. 본
 * 가드는 backend schema 의 단순 string literal 만 처리하므로 실용 한도 안.
 */
function skipString(block: string, start: number): number {
  const quote = block[start];
  let i = start + 1;
  while (i < block.length && block[i] !== quote) {
    if (block[i] === "\\") i++;
    i++;
  }
  return i + 1;
}

/**
 * 정규식 capture group 으로 뽑은 string 안의 escape sequence (`\\n`, `\\"` 등)
 * 를 실제 문자로 복원. 전역 `unescape()` (deprecated) 와 명칭 충돌 회피를 위해
 * `unescapeString` 명명.
 */
function unescapeString(s: string): string {
  return s.replace(/\\(['"`\\nrt])/g, (_, ch) => {
    if (ch === "n") return "\n";
    if (ch === "r") return "\r";
    if (ch === "t") return "\t";
    return ch;
  });
}

describe.runIf(hasBackend)("backend-labels parity (영문 SoT → ko 매핑)", () => {
  // `describe` 콜백 최상단에서 IO 를 수행하면 vitest 의 수집 단계에서 에러가
  // 나도 `it` 들이 등록되기 전이라 사용자에게 noisy crash 로 노출된다.
  // `beforeAll` 안으로 옮겨 수집과 IO 를 분리.
  let schemaFiles: string[];
  const allWarnings = new Set<string>();
  const allLabels = new Set<string>();
  const allDescriptions = new Set<string>();

  beforeAll(() => {
    schemaFiles = walkSchemaFiles(backendNodesRoot);
    for (const file of schemaFiles) {
      const source = fs.readFileSync(file, "utf8");
      for (const w of extractWarningMessages(source)) allWarnings.add(w);
      const top = extractNodeMetadataTopFields(source);
      for (const l of top.labels) allLabels.add(l);
      for (const d of top.descriptions) allDescriptions.add(d);
    }
  });

  it("backend warningRules 의 모든 message 가 WARNING_KO 에 매핑돼요", () => {
    const koKeys = new Set(Object.keys(WARNING_KO));
    const missing = [...allWarnings].filter((m) => !koKeys.has(m)).sort();
    expect(
      missing,
      `backend warningRules 가 발행하지만 WARNING_KO 에 매핑이 없는 메시지 ${missing.length} 건:\n` +
        missing.map((s) => `  - ${JSON.stringify(s)}`).join("\n") +
        "\n→ codebase/frontend/src/lib/i18n/backend-labels.ts 의 WARNING_KO 에 한국어 매핑을 추가해주세요. (spec/conventions/i18n-userguide.md Principle 3)",
    ).toEqual([]);
  });

  it("backend NodeMetadata 의 모든 label 이 NODE_LABEL_KO 에 매핑돼요", () => {
    const koKeys = new Set(Object.keys(NODE_LABEL_KO));
    const missing = [...allLabels].filter((l) => !koKeys.has(l)).sort();
    expect(
      missing,
      `backend NodeMetadata.label 이지만 NODE_LABEL_KO 에 매핑이 없는 라벨 ${missing.length} 건:\n` +
        missing.map((s) => `  - ${JSON.stringify(s)}`).join("\n") +
        "\n→ codebase/frontend/src/lib/i18n/backend-labels.ts 의 NODE_LABEL_KO 에 한국어 매핑을 추가해주세요. (Principle 3 / Principle 4)",
    ).toEqual([]);
  });

  it("backend NodeMetadata 의 모든 description 이 NODE_DESCRIPTION_KO 에 매핑돼요", () => {
    const koKeys = new Set(Object.keys(NODE_DESCRIPTION_KO));
    const missing = [...allDescriptions].filter((d) => !koKeys.has(d)).sort();
    expect(
      missing,
      `backend NodeMetadata.description 이지만 NODE_DESCRIPTION_KO 에 매핑이 없는 설명 ${missing.length} 건:\n` +
        missing.map((s) => `  - ${JSON.stringify(s)}`).join("\n") +
        "\n→ codebase/frontend/src/lib/i18n/backend-labels.ts 의 NODE_DESCRIPTION_KO 에 한국어 매핑을 추가해주세요. (Principle 3 / Principle 4)",
    ).toEqual([]);
  });

  // 현재 backend 노드 카탈로그(7 카테고리 27 노드) 대비 여유 마진.
  // 절반 가량으로 줄어들면 ratchet 가드가 의도된 검증 범위를 잃었을 가능성.
  const MIN_EXPECTED_NODE_SCHEMAS = 10;

  it(`발견한 schema 파일이 sanity 수준이에요 (>= ${MIN_EXPECTED_NODE_SCHEMAS} 개)`, () => {
    expect(schemaFiles.length).toBeGreaterThanOrEqual(MIN_EXPECTED_NODE_SCHEMAS);
  });
});

// 캔버스 저장을 거부하는 고정 영문 문구와 그 문구를 내는 서버 파일(CLE-WF-EDITOR 「저장이 거부되거나 실패할 때」).
// 저장을 거부하는 문구를 서버에 더하면 여기와 WARNING_KO 에 함께 올린다. 새 문구를 빠뜨린 것은 이 테스트가 잡지 못한다.
const SAVE_REJECT_MESSAGES: Record<string, string[]> = {
  "modules/workflows/workflows.service.ts": [
    "Container node not found in this canvas",
    "Tool owner node not found in this canvas",
    "Source node not found in this canvas",
    "Target node not found in this canvas",
    "Node id is already used by another workflow",
    "Workflow must contain a Manual Trigger node",
    "Workflow cannot contain more than one Manual Trigger node",
  ],
  "modules/integrations/integration-visibility.ts": ["Integration not found"],
  "modules/integrations/node-integration-ref-check.ts": [
    "Procedure book not found",
  ],
  "modules/integrations/sop-agent-config-check.ts": [
    "Select an HTTP integration for this connection.",
    "Select a Cafe24 integration for this connection.",
    "Select a MakeShop integration for this connection.",
    "Select an email integration for this connection.",
    "Select a webhook integration for this connection.",
    "Select an MCP integration for this connection.",
    "Select an HTTP integration that has a base URL.",
  ],
  "nodes/ai/sop-agent/sop-agent.schema.ts": [
    "Expressions are not allowed here. Only the two model ID fields accept expressions.",
    "Unknown connection key. Use http, cafe24, makeshop, email, webhook or mcp.",
    "Must be a UUID.",
  ],
  "nodes/flow/workflow/workflow.schema.ts": [
    'Parameter name "identity" is reserved. Use a different name.',
  ],
};

describe("저장을 거부하는 고정 문구", () => {
  it.each(Object.values(SAVE_REJECT_MESSAGES).flat())(
    "%s 에 한국어 문구가 있다",
    (message) => {
      expect(WARNING_KO).toHaveProperty([message], expect.stringMatching(/[가-힣]/));
    },
  );

  it.runIf(hasBackend).each(Object.entries(SAVE_REJECT_MESSAGES))(
    "%s 에 목록의 문구가 따옴표로 묶인 그대로 있다",
    (file, messages) => {
      const source = fs
        .readFileSync(path.join(backendNodesRoot, "..", file), "utf8")
        // 예약 이름은 서버가 상수로 끼워 넣는다. 상수 값이 바뀌면 문구도 달라지므로 값을 읽어 채운다.
        .replace(
          /\$\{RESERVED_INPUT_MAPPING_PARAM_NAME\}/g,
          (_, offset, whole) =>
            /RESERVED_INPUT_MAPPING_PARAM_NAME = '([^']+)'/.exec(whole)?.[1] ??
            "",
        );
      const missing = messages.filter(
        (message) =>
          !["'", '"', "`"].some((q) => source.includes(`${q}${message}${q}`)),
      );
      expect(missing, `${file} 에 없는 문구`).toEqual([]);
    },
  );
});

describe("지식 저장소 문서의 처리 에러 문구 (CLE-KB-EMBED-REPROC 「실패 문구」)", () => {
  // 문구는 두 곳에서 온다. 문서 처리의 문구 표와 모델 호출 에러를 바꾸는 LLM 서비스 함수의 반환값이다.
  function serverMessages(): string[] {
    const read = (file: string) =>
      fs.readFileSync(path.join(backendNodesRoot, "..", "modules", file), "utf8");
    const table = /DOCUMENT_ERROR_MESSAGES = \{([\s\S]*?)\} as const;/.exec(
      read("knowledge-base/document-error.ts"),
    )?.[1];
    return [
      ...(table ?? "").matchAll(/^\s+(?:\w+:\s+)?'(.+)',$/gm),
      ...read("llm/utils/sanitize-error.util.ts").matchAll(/return '(.+)';/g),
    ].map((match) => match[1]);
  }

  it.runIf(hasBackend)("매핑 표의 키가 서버의 문구와 같다", () => {
    expect(Object.keys(DOCUMENT_ERROR_KO).sort()).toEqual(serverMessages().sort());
  });

  it("ko 화면에는 한국어를, 매핑에 없는 값과 en 화면에는 저장된 값을 돌려준다", () => {
    for (const [message, korean] of Object.entries(DOCUMENT_ERROR_KO)) {
      expect(korean).toMatch(/[가-힣]/);
      expect(translateDocumentError(message, "ko")).toBe(korean);
      expect(translateDocumentError(message, "en")).toBe(message);
    }
    expect(translateDocumentError("constructor", "ko")).toBe("constructor");
  });
});

// SOP 에이전트 노드가 `output.error.code` 로 내는 코드 다섯(CLE-NODE-SOP-EXEC 「에러 코드」).
// 도구 실행기 코드(`SOP_TOOL_*`)는 error 포트 코드가 아니라서 아래 SOP_TOOL_ERROR_CODES 에 따로 둔다.
const SOP_NODE_ERROR_CODES = [
  "SOP_BOOK_NOT_FOUND",
  "SOP_BOOK_NOT_APPROVED",
  "SOP_CONNECTION_MISSING",
  "SOP_WORKFLOW_MISSING",
  "SOP_TURN_FAILED",
];

// SOP 도구 실행기 코드 23개(CLE-SOP-TOOL-OWNER 「실행기 코드」, CLE-API-ERRCODES-SOP §6.27).
// 처리 넘김 출력 `detail.code` 와 추적 이벤트 `tool_call` 에 실린다. 이 목록이 백엔드
// `sop/tool/sop-tool-codes.ts` 와 어긋나면 아래 「SOP 도구 실행기 코드 대조」가 잡는다.
const SOP_TOOL_ERROR_CODES = [
  "SOP_TOOL_NOT_FOUND",
  "SOP_TOOL_INVALID_INPUT",
  "SOP_TOOL_REJECTED",
  "SOP_TOOL_ALREADY_APPLIED",
  "SOP_TOOL_AUTH_FAILED",
  "SOP_TOOL_SCOPE_MISSING",
  "SOP_TOOL_ROLE_DENIED",
  "SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH",
  "SOP_TOOL_CONTRACT_NOT_FOUND",
  "SOP_TOOL_NO_CONNECTION",
  "SOP_TOOL_NO_WORKFLOW",
  "SOP_TOOL_WORKFLOW_NOT_CALLABLE",
  "SOP_TOOL_BINDING_INVALID",
  "SOP_TOOL_CALL_INVALID",
  "SOP_TOOL_SEARCH_NOT_CONFIGURED",
  "SOP_TOOL_UNAVAILABLE",
  "SOP_TOOL_TIMEOUT",
  "SOP_TOOL_TARGET_BUSY",
  "SOP_TOOL_LEDGER_UNAVAILABLE",
  "SOP_TOOL_SEARCH_UNAVAILABLE",
  "SOP_TOOL_UNKNOWN_OUTCOME",
  "SOP_TOOL_ALREADY_STARTED",
  "SOP_TOOL_OUTPUT_MISMATCH",
];

/**
 * i18n Principle 3-C 자동 가드 — 코드/동적 backend 메시지 localization parity.
 *
 * 기존 P1-B(위 describe)는 `*.schema.ts` 의 **정적** warningRules[].message 만
 * 커버한다. 동적 graphWarningRules 메시지(`${node.label}` 보간)와 error 코드는
 * P1-B 미커버이며 아래 P3-C-1 / P3-C-2 가 전담한다 (ruleId·code 는 렌더 메시지가
 * 동적이어도 정적 상수라 키 parity 검증이 성립).
 *
 * SoT: spec/conventions/i18n-userguide.md Principle 3-C.
 */
describe("i18n Principle 3-C — 코드/동적 메시지 매핑 parity", () => {
  // backend-only graph warning ruleId (WorkflowsService 가 async 통합 조회로
  // 평가 → shared `@workflow/graph-warning-rules` 밖이라 GRAPH_WARNING_RULES_BY_TYPE
  // 자동 스캔 사각지대). 편집기 스토어의 `BACKEND_ONLY_GRAPH_WARNING_RULE_IDS` 를 함께 넣어
  // KO 매핑 누락을 빌드 시 차단한다. `backend-graph-warning-rule-ids.contract.test.ts` 는 그 목록이 백엔드
  // `src/nodes` · `src/modules/workflows` 의 `export const *_RULE_ID` 값과 같은지 본다.
  it("P3-C-1: 등재된 모든 graphWarningRule ruleId 가 GRAPH_WARNING_KO 에 매핑돼요", () => {
    const ruleIds = [
      // per-node-type rules
      ...Object.values(GRAPH_WARNING_RULES_BY_TYPE).flatMap((rules) =>
        rules.map((r) => r.id),
      ),
      // graph-level rules (GRAPH_WARNING_RULES_BY_TYPE 밖의 그래프 전역 규칙)
      UNESCAPABLE_CYCLE_RULE_ID,
      // backend-only rules (shared package 밖)
      ...BACKEND_ONLY_GRAPH_WARNING_RULE_IDS,
    ].sort();
    const koKeys = new Set(Object.keys(GRAPH_WARNING_KO));
    const missing = ruleIds.filter((id) => !koKeys.has(id));
    expect(
      missing,
      `GRAPH_WARNING_KO 에 매핑이 없는 graphWarningRule ruleId ${missing.length} 건:\n` +
        missing.map((s) => `  - ${s}`).join("\n") +
        "\n→ codebase/frontend/src/lib/i18n/backend-labels.ts 의 GRAPH_WARNING_KO 에 한국어 템플릿을 추가해주세요. (Principle 3-C)",
    ).toEqual([]);
  });

  it("P3-C-2: user-facing 등록 error 코드가 ERROR_KO 에 매핑돼요", () => {
    // "user-facing localized" 로 등록한 코드 집합. ErrorCode enum 전체가 아니라
    // 사용자 노출이 확정된 코드만 — 점진 확장 (Principle 3-C 범위).
    const LOCALIZED_ERROR_CODES = [
      "GRAPH_VALIDATION_FAILED",
      // Background 본문을 끝낸 입력 대기(CLE-EXEC-CONTAINER-BG 「본문의 입력 대기」).
      "BACKGROUND_BODY_INPUT_WAIT",
      // 서버가 멈춰 끝나지 못한 노드 실행.
      "SERVER_INTERRUPTED",
      // 결과를 기다리며 부른 자식 실행의 코드 넷(CLE-EXEC-AWAIT).
      "CALLED_EXECUTION_INPUT_WAIT",
      "CALLER_WAIT_TIMEOUT",
      "CALLER_ENDED",
      "CALLER_LOST",
      // SSRF 차단 코드군 (CLE-NODE-INT-COMMON-ERROR) — 사용자에게 차단 사유를
      // 한국어로 안내. HTTP/DB 가 대칭으로 ERROR_KO 에 매핑돼 있어야 한다.
      "HTTP_BLOCKED",
      "DB_HOST_BLOCKED",
      // 공용 @WorkspaceId() 데코레이터 코드 — chat-channel 전용 아니나 다수
      // user-facing 엔드포인트에서 노출되고 triggers 안내에도 등재 (spec §1.3 canonical).
      "WORKSPACE_ID_REQUIRED",
      // hooks webhook **인입** 경로 코드 (spec/data-flow/10-triggers.md) — chat-channel
      // API 코드가 아니다. 아래 `CHAT_CHANNEL_CODES` 위 주석은 처음부터 이렇게 적고
      // 있었는데 이 목록의 주석만 §5.4 블록에 묶어 두어 서로를 반증하고 있었다.
      "TRIGGER_NOT_FOUND",
      // chat-channel API 에러 코드 (spec/5-system/15-chat-channel.md §5.4).
      // 채팅 채널 트리거 설정·봇 토큰 회전 흐름에서 반환.
      "INVALID_BOT_TOKEN",
      "CHAT_CHANNEL_NOT_CONFIGURED",
      "CHAT_CHANNEL_PROVIDER_UNKNOWN",
      "CHAT_CHANNEL_ENDPOINT_REQUIRED",
      // setupChannel(봇 토큰 회전) 실패 코드 (spec §5.4).
      "BOT_TOKEN_INVALID",
      "CHAT_CHANNEL_SETUP_FAILED",
      // AI 노드가 쓸 수 없는 답을 받았을 때의 코드(CLE-NODE-AGENT-ERROR 「막힌 빈 답」).
      "LLM_RESPONSE_INVALID",
      // SOP 에이전트 노드의 error 포트 코드 다섯(CLE-NODE-SOP-EXEC 「에러 코드」).
      ...SOP_NODE_ERROR_CODES,
      // SOP 도구 실행기 코드 23개(CLE-NODE-SOP-EXEC 「도구 실행기 코드」).
      ...SOP_TOOL_ERROR_CODES,
    ];
    const koKeys = new Set(Object.keys(ERROR_KO));
    const missing = LOCALIZED_ERROR_CODES.filter((c) => !koKeys.has(c));
    expect(
      missing,
      `ERROR_KO 에 매핑이 없는 user-facing error 코드 ${missing.length} 건:\n` +
        missing.map((s) => `  - ${s}`).join("\n") +
        "\n→ codebase/frontend/src/lib/i18n/backend-labels.ts 의 ERROR_KO 에 한국어 메시지를 추가해주세요. (Principle 3-C)",
    ).toEqual([]);
  });
});

/**
 * SUMMARY#5 — translateGraphWarning / translateBackendError 직접 단위 테스트.
 * 로케일 분기 · params 보간 · fallback · null params 처리를 직접 검증한다
 * (기존 parity 가드는 키 존재 여부만 검증하며 함수 동작은 미커버).
 */
describe("translateGraphWarning — 직접 단위 테스트", () => {
  const NESTED_DEPTH_RULE_ID = "parallel:nested-depth-exceeded";
  const CONCURRENCY_CAP_RULE_ID = "parallel:nested-concurrency-cap";

  it("(1) ko + known ruleId + params → 한국어 보간 문자열 반환", () => {
    const result = {
      ruleId: NESTED_DEPTH_RULE_ID,
      message: 'Parallel "Outer" has nested "Middle" which has "Inner".',
      params: { node: "Outer", child: "Middle", grand: "Inner" },
    };
    const translated = translateGraphWarning(result, "ko");
    // 한국어 보간 결과여야 하며 params 값이 포함돼야 함
    expect(translated).toContain("Outer");
    expect(translated).toContain("Middle");
    expect(translated).toContain("Inner");
    // 영문 원문 그대로가 아닌 한국어 템플릿이 적용돼야 함
    expect(translated).not.toBe(result.message);
  });

  it("(2) ko + unknown ruleId → 영문 fallback(result.message) 반환", () => {
    const result = {
      ruleId: "unknown:rule-does-not-exist",
      message: "some english fallback message",
    };
    const translated = translateGraphWarning(result, "ko");
    expect(translated).toBe(result.message);
  });

  it("(3) en 로케일 → 영문 fallback(result.message) 반환 (ruleId 무관)", () => {
    const result = {
      ruleId: NESTED_DEPTH_RULE_ID,
      message: 'Parallel "Outer" nested depth exceeded.',
      params: { node: "Outer", child: "Middle", grand: "Inner" },
    };
    const translated = translateGraphWarning(result, "en");
    expect(translated).toBe(result.message);
  });

  it("(4) ko + known ruleId + params 없음(undefined) → template 빈 보간(graceful)", () => {
    const result = {
      ruleId: NESTED_DEPTH_RULE_ID,
      message: 'Parallel depth exceeded.',
      // params 없음
    };
    const translated = translateGraphWarning(result, "ko");
    // params 없으면 interpolate 는 template 그대로 반환 (placeholder 는 빈 문자열로 대체)
    expect(typeof translated).toBe("string");
    expect(translated.length).toBeGreaterThan(0);
  });

  it("(5) ko + concurrency-cap ruleId + params → 보간 값 포함", () => {
    const result = {
      ruleId: CONCURRENCY_CAP_RULE_ID,
      message: "Concurrency cap exceeded.",
      params: {
        node: "Outer",
        child: "Inner",
        outerEffective: 4,
        innerEffective: 4,
        product: 16,
        cap: 12,
      },
    };
    const translated = translateGraphWarning(result, "ko");
    expect(translated).toContain("Outer");
    expect(translated).toContain("Inner");
    expect(translated).toContain("16");
    expect(translated).toContain("12");
    expect(translated).not.toBe(result.message);
  });
});

describe("SOP 에이전트 그래프 경고 — 한국어 문구 (CLE-NODE-SOP-CONFIG 「그래프 경고」)", () => {
  it("member-source-mismatch 는 스펙 문장을 그대로 써요", () => {
    expect(
      translateGraphWarning(
        {
          ruleId: "sop_agent:member-source-mismatch",
          message: "english fallback",
        },
        "ko",
      ),
    ).toBe(
      "웹채팅 트리거의 회원 ID 출처를 이 노드의 Cafe24 연결로 설정해 주세요. 출처가 이 쇼핑몰이 아니면 본인 확인이 필요한 도구를 쓸 수 없어요.",
    );
  });

  it("knowledge-base-missing 은 스펙의 한국어 문구로 보여요", () => {
    expect(
      translateGraphWarning(
        { ruleId: "sop_agent:knowledge-base-missing", message: "english fallback" },
        "ko",
      ),
    ).toBe(
      "이 노드가 찾아볼 지식 저장소를 골라 주세요. 고르지 않았거나 지워졌으면 검색 결과 없이 답해요.",
    );
  });

  it("connection-missing 은 params.service 를 보간해요", () => {
    const translated = translateGraphWarning(
      {
        ruleId: "sop_agent:connection-missing",
        message: "english fallback",
        params: { service: "cafe24" },
      },
      "ko",
    );
    expect(translated).toContain("cafe24");
    expect(translated).not.toContain("{{");
  });

  it("connection-permission 은 params.service 와 operations 를 보간해요", () => {
    const translated = translateGraphWarning(
      {
        ruleId: "sop_agent:connection-permission",
        message: "english fallback",
        params: { service: "cafe24", operations: "orders.list, orders.cancel" },
      },
      "ko",
    );
    expect(translated).toContain("cafe24");
    expect(translated).toContain("orders.list, orders.cancel");
    expect(translated).not.toContain("{{");
  });

  it.each([
    [
      "sop_agent:workflow-missing",
      "「교환 접수」에 연결할 워크플로우를 골라 주세요. 고르지 않았거나 지워졌으면 이 노드에서 대화를 시작할 수 없어요.",
    ],
    [
      "sop_agent:workflow-waits-input",
      "「교환 접수」에 고른 워크플로우에 입력을 기다리는 노드가 있어서 부를 수 없어요. 그 노드를 빼 주세요.",
    ],
    [
      "sop_agent:workflow-params",
      "「교환 접수」에 고른 워크플로우의 파라미터가 절차집과 맞지 않아요: orderId, count",
    ],
  ])("%s 는 이름표를 끼운 스펙 문장으로 보여요", (ruleId, text) => {
    expect(
      translateGraphWarning(
        { ruleId, message: "english fallback", params: { workflow: "교환 접수", params: "orderId, count" } },
        "ko",
      ),
    ).toBe(text);
  });

  it("book-not-approved 는 params 가 있어도 보간 자리 없이 한국어로 보여요", () => {
    const translated = translateGraphWarning(
      {
        ruleId: "sop_agent:book-not-approved",
        message: "english fallback",
        params: { procedureBookId: "11111111-1111-4111-8111-111111111111" },
      },
      "ko",
    );
    expect(translated).not.toBe("english fallback");
    expect(translated).not.toContain("{{");
  });

  it("영어 로케일은 백엔드 영문 메시지를 그대로 보여요", () => {
    expect(
      translateGraphWarning(
        { ruleId: "sop_agent:connection-missing", message: "Connection missing." },
        "en",
      ),
    ).toBe("Connection missing.");
  });
});

describe("translateBackendError — 직접 단위 테스트", () => {
  const KNOWN_CODE = "GRAPH_VALIDATION_FAILED";
  const FALLBACK = "Graph validation failed. Check the canvas.";

  it("(1) ko + known code + params → 한국어 보간 문자열 반환", () => {
    // GRAPH_VALIDATION_FAILED 는 params 보간 없는 단순 메시지이므로 한국어 그대로 반환
    const translated = translateBackendError(KNOWN_CODE, undefined, "ko", FALLBACK);
    expect(translated).toBe(ERROR_KO[KNOWN_CODE]);
    expect(translated).not.toBe(FALLBACK);
  });

  it("(2) ko + unknown code → fallback(영문 message) 반환", () => {
    const translated = translateBackendError("UNKNOWN_CODE", undefined, "ko", FALLBACK);
    expect(translated).toBe(FALLBACK);
  });

  it("(3) en 로케일 → fallback(영문 message) 반환 (code 무관)", () => {
    const translated = translateBackendError(KNOWN_CODE, undefined, "en", FALLBACK);
    expect(translated).toBe(FALLBACK);
  });

  it.each(["constructor", "toString", "__proto__"])(
    "ko + 객체 기본 속성 이름(%s)을 코드로 받아도 fallback 을 반환한다",
    (code) => {
      expect(translateBackendError(code, undefined, "ko", FALLBACK)).toBe(FALLBACK);
    },
  );

  it("(4) params undefined → graceful (template 에 placeholder 없으면 그대로 반환)", () => {
    const translated = translateBackendError(KNOWN_CODE, undefined, "ko", FALLBACK);
    expect(typeof translated).toBe("string");
    expect(translated.length).toBeGreaterThan(0);
  });

  it("(5) ko + HTTP_BLOCKED (SSRF) → 한국어 안내 반환 (영문 fallback 아님)", () => {
    const fallback = "Request blocked by SSRF policy.";
    const translated = translateBackendError("HTTP_BLOCKED", undefined, "ko", fallback);
    expect(translated).toBe(ERROR_KO["HTTP_BLOCKED"]);
    expect(translated).not.toBe(fallback);
    expect(translated).toContain("SSRF");
  });

  it("(6) ko + DB_HOST_BLOCKED (SSRF) → 한국어 안내 반환 (HTTP 와 대칭)", () => {
    const fallback = "Database host blocked by SSRF policy.";
    const translated = translateBackendError("DB_HOST_BLOCKED", undefined, "ko", fallback);
    expect(translated).toBe(ERROR_KO["DB_HOST_BLOCKED"]);
    expect(translated).not.toBe(fallback);
  });

  // chat-channel 관련 에러 코드 7종 (대부분 spec/5-system/15-chat-channel.md §5.4;
  // TRIGGER_NOT_FOUND 은 hooks webhook inbound 경로 spec/data-flow/10-triggers.md) —
  // ko 로케일에서 한국어 안내 반환, en 로케일에서 영문 fallback 반환을 검증.
  const CHAT_CHANNEL_CODES = [
    "INVALID_BOT_TOKEN",
    "TRIGGER_NOT_FOUND",
    "CHAT_CHANNEL_NOT_CONFIGURED",
    "CHAT_CHANNEL_PROVIDER_UNKNOWN",
    "CHAT_CHANNEL_ENDPOINT_REQUIRED",
    "BOT_TOKEN_INVALID",
    "CHAT_CHANNEL_SETUP_FAILED",
  ];

  it("(7) ko + chat-channel 에러 코드 7종 → 각 ERROR_KO 한국어 메시지 반환 (영문 fallback 아님)", () => {
    for (const code of CHAT_CHANNEL_CODES) {
      const fallback = `english fallback for ${code}`;
      const translated = translateBackendError(code, undefined, "ko", fallback);
      expect(translated, code).toBe(ERROR_KO[code]);
      expect(translated, code).not.toBe(fallback);
    }
  });

  it("(8) en + chat-channel 에러 코드 → 영문 fallback 반환 (code 무관)", () => {
    for (const code of CHAT_CHANNEL_CODES) {
      const fallback = `english fallback for ${code}`;
      const translated = translateBackendError(code, undefined, "en", fallback);
      expect(translated, code).toBe(fallback);
    }
  });

  it("(9) ko + WORKSPACE_ID_REQUIRED (공용 데코레이터 코드) → 한국어 안내 반환", () => {
    const fallback = "Workspace context is required.";
    const translated = translateBackendError("WORKSPACE_ID_REQUIRED", undefined, "ko", fallback);
    expect(translated).toBe(ERROR_KO["WORKSPACE_ID_REQUIRED"]);
    expect(translated).not.toBe(fallback);
  });

  it("(10) ko + SOP 에이전트 노드 에러 코드 다섯 → 각 ERROR_KO 한국어 문구 반환 (영문 fallback 아님)", () => {
    for (const code of SOP_NODE_ERROR_CODES) {
      const fallback = `english fallback for ${code}`;
      const translated = translateBackendError(code, undefined, "ko", fallback);
      expect(translated, code).toBe(ERROR_KO[code]);
      expect(translated, code).not.toBe(fallback);
      expect(translated, code).toMatch(/[가-힣]/);
      expect(translated, code).not.toContain("{{");
    }
  });

  it("(11) en + SOP 에이전트 노드 에러 코드 → 영문 fallback 반환", () => {
    for (const code of SOP_NODE_ERROR_CODES) {
      const fallback = `english fallback for ${code}`;
      expect(translateBackendError(code, undefined, "en", fallback), code).toBe(fallback);
    }
  });

  it("(12) SOP_CONNECTION_MISSING 은 details 를 보간하지 않는 고정 문구예요", () => {
    // ERROR_KO 의 보간 값은 백엔드가 `params` 로 보낸 것뿐이다(CLE-UI-I18N-BACKEND 규칙 5
    // 「끼워 넣기 계약」). 이 코드에는 `details.service` · `details.cause` 만 있고 `params` 는
    // 없어서 템플릿에 보간 자리를 두지 않는다. 누가 details 를 params 로 넘겨도 문구는 같다.
    const template = ERROR_KO["SOP_CONNECTION_MISSING"];
    expect(template).not.toMatch(/\{\{/);
    const withDetails = translateBackendError(
      "SOP_CONNECTION_MISSING",
      { service: "cafe24", cause: "not_found" },
      "ko",
      "Connection for cafe24 is missing or unusable (not_found).",
    );
    expect(withDetails).toBe(template);
  });
});

/**
 * SOP 도구 실행기 코드 대조. 코드의 정본은 백엔드 `sop/tool/sop-tool-codes.ts` 의 `SOP_TOOL_CODES` 다.
 * 그 표와 이 파일의 목록, `ERROR_KO` 의 `SOP_TOOL_*` 키가 같아야 한다. 백엔드에 코드가 생기거나
 * 빠지면 이 대조가 실패하고 ERROR_KO 문장과 「절차 추적」 탭 사전(`sop-trace-labels.ts`)을 함께 고친다.
 */
describe.runIf(backendSopToolSourceAvailable)("SOP 도구 실행기 코드 대조", () => {
  it("백엔드 코드 표의 키마다 분류를 읽어요 (표 형식이 바뀌면 여기서 멈춰요)", () => {
    const keys = readBackendSopToolCodeKeys();
    expect(keys.length).toBeGreaterThan(0);
    expect(readBackendSopToolCodes().map((c) => c.code)).toEqual(keys);
  });

  it("백엔드 코드 표와 SOP_TOOL_ERROR_CODES 목록이 같아요", () => {
    expect([...readBackendSopToolCodeKeys()].sort()).toEqual(
      [...SOP_TOOL_ERROR_CODES].sort(),
    );
  });

  it("ERROR_KO 의 SOP_TOOL_* 키는 백엔드 코드 표의 키와 같아요 (빠진 키도 남는 키도 없어요)", () => {
    const koKeys = Object.keys(ERROR_KO)
      .filter((k) => k.startsWith("SOP_TOOL_"))
      .sort();
    expect(koKeys).toEqual([...readBackendSopToolCodeKeys()].sort());
  });
});

describe("SOP 도구 실행기 코드 문장", () => {
  it("ko 에서 한국어 해요체 고정 문장을 돌려줘요", () => {
    for (const code of SOP_TOOL_ERROR_CODES) {
      const fallback = `english fallback for ${code}`;
      const translated = translateBackendError(code, undefined, "ko", fallback);
      expect(translated, code).toBe(ERROR_KO[code]);
      expect(translated, code).toMatch(/[가-힣]/);
      // 백엔드가 `params` 를 보내지 않는 코드라 보간 자리를 두지 않는다(CLE-UI-I18N-BACKEND 규칙 5).
      expect(translated, code).not.toContain("{{");
      // 운영자가 보는 편집기 화면 문구는 해요체다(CLE-UI-I18N 규칙 7).
      expect(translated, code).not.toMatch(/습니다|합니다/);
    }
  });

  it("en 에서는 fallback 을 그대로 돌려줘요 (영문 문장은 백엔드 메시지가 정본이에요)", () => {
    for (const code of SOP_TOOL_ERROR_CODES) {
      expect(translateBackendError(code, undefined, "en", ""), code).toBe("");
    }
  });
});

describe("translateNodeError — 노드 에러 표시 문구", () => {
  const MESSAGE = "boom";

  it("ko + ERROR_KO 에 있는 코드면 한국어 문구", () => {
    expect(translateNodeError("CODE_EXECUTION_FAILED", MESSAGE, "ko")).toBe(
      ERROR_KO.CODE_EXECUTION_FAILED,
    );
  });

  it("ko + 매핑이 없는 코드면 영문 message", () => {
    // 실제 코드를 쓰면 그 코드에 문구를 추가할 때 이 테스트가 깨지므로 합성 코드를 쓴다.
    const UNMAPPED_CODE = "UNMAPPED_TEST_CODE";
    expect(Object.hasOwn(ERROR_KO, UNMAPPED_CODE)).toBe(false);
    expect(translateNodeError(UNMAPPED_CODE, MESSAGE, "ko")).toBe(MESSAGE);
  });

  it("ko + 코드가 없으면 영문 message", () => {
    expect(translateNodeError(undefined, MESSAGE, "ko")).toBe(MESSAGE);
  });

  it("en 이면 코드와 무관하게 영문 message", () => {
    expect(translateNodeError("CODE_EXECUTION_FAILED", MESSAGE, "en")).toBe(MESSAGE);
  });
});
