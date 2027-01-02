import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

/**
 * Hydration coverage guard.
 *
 * CLE-EXEC-HYDRATION 「출력 필드별 복원 매트릭스」 — backend handler 가 저장하는 노드 출력 필드
 * (`output.result.*` · `output.error` 와 대기 출력의 `output.interaction` · 최상위 `conversationConfig`)를
 * frontend 의 hydration 함수가 읽는지 소스에서 확인한다. 실행 내역 화면에서 presentations 가 보이지 않던
 * 회귀(PR #271)와 같은 누락을 막는다. 주석은 걷어내고 대조하므로 주석에만 남은 필드명은 통과하지 않는다.
 * 읽은 값을 어떻게 쓰는지는 각 함수의 동작 테스트가 본다.
 *
 * 매트릭스 항목 1줄당 한 entry. 추가/삭제는 spec 매트릭스 + 본 테이블 동시
 * 갱신.
 */

const REPO_ROOT = resolve(__dirname, "../../../../../../");
const F = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), "utf-8");

/** 주석을 뺀 소스. 파서를 거치므로 문자열 안의 `//` 와 정규식 리터럴은 그대로 남는다. */
function stripComments(fileName: string, source: string): string {
  return ts
    .createPrinter({ removeComments: true })
    .printFile(
      ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true),
    );
}

interface CoverageRow {
  /** Field name as it appears in the persisted node output (`output.result.*` unless noted) */
  field: string;
  /** Frontend hydration source files that must reference the field literal. */
  sites: string[];
}

// 정본: NERV CLE-EXEC-HYDRATION 「출력 필드별 복원 매트릭스」.
const COVERAGE_MATRIX: CoverageRow[] = [
  {
    field: "messages",
    sites: [
      // 저장된 대화를 붙이는 `append-stored-messages.ts` 도 이 파일의 `readStoredOutput` 으로 읽는다.
      "codebase/frontend/src/lib/conversation/conversation-utils.ts",
      "codebase/frontend/src/lib/websocket/apply-execution-snapshot.ts",
    ],
  },
  {
    field: "presentations",
    sites: [
      // 저장된 대화를 붙일 때 화면에 없는 폼을 붙인다(`appendStoredMessages`).
      "codebase/frontend/src/lib/conversation/append-stored-messages.ts",
      // Last-assistant attach in completed history hydration.
      "codebase/frontend/src/lib/conversation/conversation-utils.ts",
      // Live thread snapshot (turn-level) reads turn.presentations.
      // (same file — separate function, but a grep hit is enough)
    ],
  },
  {
    field: "turnCount",
    sites: [
      // `conversation-utils.ts` 는 저장 턴 수를 읽지 않는다. 메시지를 세어 `turnIndex` 를 매긴다.
      "codebase/frontend/src/lib/websocket/apply-execution-snapshot.ts",
      // ResultTimeline reads turn count for "Turn N/M" badge.
      "codebase/frontend/src/components/editor/run-results/result-timeline.tsx",
    ],
  },
  {
    // `maxTurns` is merged in by the timeline row via
    // `buildConvConfigFromStructured` (config ∪ output.result) for structured
    // envelopes, falling back to top-level `conversationConfig` for legacy
    // rows; conversation-utils.ts itself doesn't surface it. It is *not* read
    // off `output.conversationConfig` — that path never carried `maxTurns`
    // (denominator stuck at 0), which is why the merge helper exists. See the
    // `buildConvConfigFromStructured` call site in result-timeline.tsx.
    field: "maxTurns",
    sites: [
      "codebase/frontend/src/components/editor/run-results/result-timeline.tsx",
    ],
  },
  {
    // `output.error` is surfaced by parseHistoryMessages (conversation-utils.ts)
    // which synthesises a `system_error` ConversationItem for the history view.
    // Live view is covered by use-execution-events.ts (node.failed / node.completed).
    // 정본: CLE-EXEC-HYDRATION 「출력 필드별 복원 매트릭스」 +
    //       CLE-EXEC-PREVIEW-TESTS 의 CT-S9.
    field: "error",
    sites: [
      "codebase/frontend/src/lib/conversation/conversation-utils.ts",
    ],
  },
  {
    // 저장된 출력의 최상위 `meta.turnDebug`. 턴의 LLM 호출 기록과 검색 기록이 여기서 온다.
    field: "turnDebug",
    sites: [
      "codebase/frontend/src/lib/conversation/conversation-utils.ts",
      "codebase/frontend/src/lib/websocket/use-execution-events.ts",
      "codebase/frontend/src/components/editor/run-results/output-shape.ts",
    ],
  },
  // 아래 셋은 `output.result.*` 밖의 대기 출력 필드다.
  {
    // `render_form` 대기의 `output.interaction`(`ai_form_render`).
    field: "interaction",
    sites: ["codebase/frontend/src/lib/websocket/apply-execution-snapshot.ts"],
  },
  {
    // SOP 에이전트 노드 대기의 최상위 `conversationConfig`.
    field: "pendingConfirmations",
    sites: ["codebase/frontend/src/lib/websocket/apply-execution-snapshot.ts"],
  },
  {
    field: "pendingChoices",
    sites: ["codebase/frontend/src/lib/websocket/apply-execution-snapshot.ts"],
  },
];

describe("노드 출력 필드 hydration coverage", () => {
  it("대조하기 전에 주석만 걷어낸다", () => {
    const stripped = stripComments(
      "sample.ts",
      [
        "// output.interaction",
        "/** `pendingChoices` */",
        'const url = "https://example.com"; // .turnCount',
        "const re = /\\/\\*.maxTurns/;",
      ].join("\n"),
    );

    expect(stripped).not.toMatch(/interaction|pendingChoices|turnCount/);
    expect(stripped).toContain("https://example.com");
    expect(stripped).toContain("maxTurns");
  });

  for (const row of COVERAGE_MATRIX) {
    for (const site of row.sites) {
      it(`'${row.field}' is referenced in ${site}`, () => {
        const src = stripComments(site, F(site));
        // Match the field as either a property key (e.g. `result.messages`,
        // `result["messages"]`) or a destructured / typed identifier.
        const patterns = [
          new RegExp(`\\.${row.field}\\b`),
          new RegExp(`['"\\\`]${row.field}['"\\\`]`),
        ];
        const hit = patterns.some((p) => p.test(src));
        expect(
          hit,
          `Field '${row.field}' missing from ${site}. ` +
            `정본: CLE-EXEC-HYDRATION 「출력 필드별 복원 매트릭스」`,
        ).toBe(true);
      });
    }
  }
});
