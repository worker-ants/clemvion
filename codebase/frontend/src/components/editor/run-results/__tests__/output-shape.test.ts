import { describe, it, expect } from "vitest";
import { CONVERSATION_END_REASONS } from "@workflow/ai-end-reason";
import {
  extractAiMetadata,
  extractIeSnapshot,
  extractTurnDebug,
  isConversationOutput,
  unwrapNodeOutput,
} from "../output-shape";

describe("extractAiMetadata", () => {
  it("returns null for non-AI output (generic legacy payload)", () => {
    expect(extractAiMetadata({ rows: [1, 2, 3], rowCount: 3 })).toBeNull();
  });

  it("returns null when meta exists but has no AI token fields", () => {
    expect(
      extractAiMetadata({
        config: {},
        output: { rows: [] },
        meta: { statusCode: 200, duration: 12 },
      }),
    ).toBeNull();
  });

  it("extracts AI Agent legacy multi-turn metadata", () => {
    const raw = {
      interactionType: "ai_conversation",
      response: "hi",
      messages: [{ role: "user", content: "ping" }],
      turnCount: 2,
      endReason: "max_turns",
      metadata: {
        model: "openai/gpt-5",
        totalInputTokens: 100,
        totalOutputTokens: 50,
        totalTokens: 150,
        thinkingTokens: 10,
        toolCalls: 2,
        ragSources: [],
      },
    };
    expect(extractAiMetadata(raw)).toEqual({
      model: "openai/gpt-5",
      totalTokens: 150,
      requestTokens: 100,
      responseTokens: 50,
      thinkingTokens: 10,
      turnCount: 2,
      toolCalls: 2,
      ragSources: [],
      ragDiagnostics: null,
      turnDebug: [],
    });
  });

  it("extracts Text Classifier new-shape meta (no turnCount/toolCalls)", () => {
    const raw = {
      config: { categories: [], inputField: "x", multiLabel: false },
      output: { category: "a", originalInput: "x" },
      meta: {
        model: "openai/gpt-5-mini",
        inputTokens: 20,
        outputTokens: 5,
        totalTokens: 25,
      },
      port: "class_0",
    };
    expect(extractAiMetadata(raw)).toEqual({
      model: "openai/gpt-5-mini",
      totalTokens: 25,
      requestTokens: 20,
      responseTokens: 5,
      thinkingTokens: null,
      turnCount: null,
      toolCalls: null,
      ragSources: [],
      ragDiagnostics: null,
      turnDebug: [],
    });
  });

  it("extracts ragSources and ragDiagnostics from AI Agent meta", () => {
    const raw = {
      config: {},
      output: { result: { response: "ok" } },
      meta: {
        model: "openai/gpt-5",
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
        ragSources: [
          {
            chunkId: "c1",
            documentId: "d1",
            documentName: "환불 정책.md",
            content: "환불은 7일 이내…",
            score: 0.83,
            origin: "seed",
          },
          {
            chunkId: "c2",
            documentId: "d2",
            documentName: "교환 정책.md",
            content: "교환은 14일…",
            score: 0.78,
          },
        ],
        ragDiagnostics: {
          attempted: true,
          searchedKbCount: 1,
          queriesUsed: ["환불 정책", "교환 정책"],
          resultCount: 2,
        },
      },
    };
    const meta = extractAiMetadata(raw);
    expect(meta?.ragSources).toHaveLength(2);
    expect(meta?.ragSources[0]?.documentName).toBe("환불 정책.md");
    expect(meta?.ragSources[0]?.origin).toBe("seed");
    expect(meta?.ragDiagnostics?.attempted).toBe(true);
    expect(meta?.ragDiagnostics?.queriesUsed).toEqual([
      "환불 정책",
      "교환 정책",
    ]);
  });

  it.each([
    "empty_user_prompt",
    "empty_kb_list",
    "kb_unsearchable",
    "search_failed",
    "no_results",
  ])("preserves skipReason %s in ragDiagnostics", (skipReason) => {
    const raw = {
      config: {},
      output: { result: { response: "ok" } },
      meta: {
        model: "openai/gpt-5",
        inputTokens: 5,
        outputTokens: 5,
        ragDiagnostics: {
          attempted: true,
          searchedKbCount: 1,
          queriesUsed: ["주문 취소"],
          resultCount: 0,
          skipReason,
        },
      },
    };
    const meta = extractAiMetadata(raw);
    expect(meta?.ragDiagnostics?.skipReason).toBe(skipReason);
  });

  it("drops a skipReason it does not know", () => {
    const meta = extractAiMetadata({
      config: {},
      output: { result: { response: "ok" } },
      meta: {
        model: "openai/gpt-5",
        inputTokens: 5,
        outputTokens: 5,
        ragDiagnostics: {
          attempted: true,
          searchedKbCount: 1,
          queriesUsed: [],
          resultCount: 0,
          skipReason: "something_new",
        },
      },
    });
    expect(meta?.ragDiagnostics).not.toHaveProperty("skipReason");
  });

  it("extracts Information Extractor single-turn meta", () => {
    const raw = {
      config: { schema: [] },
      output: { extracted: { name: "bob" } },
      meta: {
        model: "gemini-2.5-pro",
        inputTokens: 80,
        outputTokens: 12,
        totalTokens: 92,
        thinkingTokens: 7,
      },
    };
    expect(extractAiMetadata(raw)?.thinkingTokens).toBe(7);
    expect(extractAiMetadata(raw)?.turnCount).toBeNull();
  });

  it("extracts Information Extractor multi-turn meta with turnCount from output", () => {
    const raw = {
      config: { schema: [], mode: "multi_turn" },
      output: {
        extracted: { name: "bob" },
        messages: [],
        endReason: "completed",
        turnCount: 3,
      },
      meta: {
        model: "gpt-5",
        inputTokens: 200,
        outputTokens: 80,
        totalTokens: 280,
        thinkingTokens: 15,
        interactionType: "ai_conversation",
      },
    };
    const meta = extractAiMetadata(raw);
    expect(meta?.turnCount).toBe(3);
    expect(meta?.model).toBe("gpt-5");
    expect(meta?.requestTokens).toBe(200);
    expect(meta?.responseTokens).toBe(80);
    expect(meta?.thinkingTokens).toBe(15);
  });

  it("leaves thinkingTokens null when provider doesn't report it (Anthropic)", () => {
    const raw = {
      metadata: {
        model: "claude-sonnet-4-6",
        totalInputTokens: 100,
        totalOutputTokens: 50,
        totalTokens: 150,
        toolCalls: 0,
      },
    };
    expect(extractAiMetadata(raw)?.thinkingTokens).toBeNull();
  });

  it("extracts per-turn ragSources from meta.turnDebug", () => {
    const raw = {
      config: {},
      output: { result: { response: "ok" } },
      meta: {
        model: "openai/gpt-5",
        inputTokens: 10,
        outputTokens: 5,
        ragSources: [],
        turnDebug: [
          {
            turnIndex: 1,
            llmCalls: [],
            totalDurationMs: 100,
            ragSources: [
              {
                chunkId: "c1",
                documentId: "d1",
                documentName: "환불.md",
                content: "환불은 7일",
                score: 0.9,
              },
            ],
            ragDiagnostics: {
              attempted: true,
              searchedKbCount: 1,
              queriesUsed: ["환불"],
              resultCount: 1,
            },
          },
          {
            turnIndex: 2,
            llmCalls: [],
            totalDurationMs: 80,
            ragSources: [],
            ragDiagnostics: {
              attempted: false,
              searchedKbCount: 0,
              queriesUsed: [],
              resultCount: 0,
            },
          },
        ],
      },
    };
    const meta = extractAiMetadata(raw);
    expect(meta?.turnDebug).toHaveLength(2);
    expect(meta?.turnDebug[0]?.turnIndex).toBe(1);
    expect(meta?.turnDebug[0]?.ragSources).toHaveLength(1);
    expect(meta?.turnDebug[0]?.ragSources[0]?.chunkId).toBe("c1");
    expect(meta?.turnDebug[0]?.ragDiagnostics?.attempted).toBe(true);
    expect(meta?.turnDebug[1]?.ragSources).toEqual([]);
    expect(meta?.turnDebug[1]?.ragDiagnostics?.attempted).toBe(false);
  });

  it("falls back to empty turnDebug array when payload omits the field (legacy)", () => {
    const raw = {
      config: {},
      output: { result: { response: "ok" } },
      meta: {
        model: "openai/gpt-5",
        inputTokens: 10,
        outputTokens: 5,
      },
    };
    expect(extractAiMetadata(raw)?.turnDebug).toEqual([]);
  });
});

describe("extractTurnDebug", () => {
  it("returns [] for non-array input", () => {
    expect(extractTurnDebug(null)).toEqual([]);
    expect(extractTurnDebug(undefined)).toEqual([]);
    expect(extractTurnDebug({})).toEqual([]);
    expect(extractTurnDebug("nope")).toEqual([]);
  });

  it("skips entries without a numeric turnIndex", () => {
    expect(
      extractTurnDebug([
        { turnIndex: "1", ragSources: [], ragDiagnostics: null },
        null,
        { ragSources: [] },
        {
          turnIndex: 2,
          ragSources: [
            {
              chunkId: "c",
              documentId: "d",
              documentName: "name",
              content: "x",
              score: 0.5,
            },
          ],
          ragDiagnostics: null,
        },
      ]),
    ).toEqual([
      {
        turnIndex: 2,
        ragSources: [
          {
            chunkId: "c",
            documentId: "d",
            documentName: "name",
            content: "x",
            score: 0.5,
          },
        ],
        ragDiagnostics: null,
      },
    ]);
  });

  it("treats missing ragSources / ragDiagnostics as empty / null (legacy turn entries)", () => {
    expect(
      extractTurnDebug([
        { turnIndex: 1, llmCalls: [], totalDurationMs: 12 },
      ]),
    ).toEqual([{ turnIndex: 1, ragSources: [], ragDiagnostics: null }]);
  });

  it("preserves turnIndex: 0 (falsy but valid)", () => {
    // typeof 0 === "number" 이라 turnIndex == null 가드를 통과해야 한다.
    // 단일턴이 turnIndex=1 부터 시작하긴 하지만 future-proof 차원에서 0 도 보존.
    expect(
      extractTurnDebug([
        { turnIndex: 0, ragSources: [], ragDiagnostics: null },
      ]),
    ).toEqual([{ turnIndex: 0, ragSources: [], ragDiagnostics: null }]);
  });
});

describe("extractIeSnapshot", () => {
  it("reads conversationConfig.extracted from waiting shape with retry info", () => {
    const raw = {
      type: "ai_conversation",
      status: "waiting_for_input",
      interactionType: "ai_conversation",
      conversationConfig: {
        message: "What is your order id?",
        messages: [],
        turnCount: 1,
        maxTurns: 10,
        extracted: { orderId: null, product: "A123" },
        missingFields: ["orderId"],
        collectionRetryCount: 1,
        maxCollectionRetries: 3,
      },
    };
    const snapshot = extractIeSnapshot(raw);
    expect(snapshot?.inProgress).toBe(true);
    expect(snapshot?.fields).toEqual({ orderId: null, product: "A123" });
    expect(snapshot?.retry).toEqual({ count: 1, max: 3 });
  });

  it("reads output.result.extracted from the post-Stage-1 shape", () => {
    const raw = {
      config: {
        schema: [
          { name: "orderId", type: "string", required: true },
          { name: "amount", type: "number", required: false },
        ],
        mode: "multi_turn",
      },
      output: {
        result: {
          extracted: { orderId: "O-1", amount: 10 },
          endReason: "completed",
          turnCount: 2,
        },
      },
      meta: { durationMs: 120, model: "gpt-5" },
      port: "completed",
      status: "ended",
    };
    const snapshot = extractIeSnapshot(raw);
    expect(snapshot?.inProgress).toBe(false);
    expect(snapshot?.fields.orderId).toBe("O-1");
    expect(snapshot?.schema).toHaveLength(2);
    expect(snapshot?.schema?.[0].name).toBe("orderId");
  });

  it("falls back to legacy output.extracted for pre-migration executions", () => {
    // Historical run-history rows may still carry the pre-Stage-1 shape.
    const raw = {
      config: { schema: [{ name: "orderId", type: "string", required: true }], mode: "multi_turn" },
      output: {
        extracted: { orderId: "O-2" },
        endReason: "completed",
        turnCount: 1,
      },
      meta: { model: "gpt-5", interactionType: "ai_conversation" },
    };
    const snapshot = extractIeSnapshot(raw);
    expect(snapshot?.inProgress).toBe(false);
    expect(snapshot?.fields.orderId).toBe("O-2");
  });

  it("returns null for non-IE output (no extracted field anywhere)", () => {
    expect(extractIeSnapshot({ rows: [] })).toBeNull();
    expect(extractIeSnapshot({ response: "hi" })).toBeNull();
  });

  it("reads output.partial.extracted from the canonical waiting shape", () => {
    // CONVENTIONS §4.3 — Information Extractor multi-turn waiting now emits
    // `output: { messages, message, turnCount, maxTurns, partial: { extracted,
    // missingFields, collectionRetryCount } }` inside the canonical envelope.
    const raw = {
      config: {
        schema: [{ name: "orderId", type: "string", required: true }],
        mode: "multi_turn",
        maxCollectionRetries: 3,
      },
      output: {
        messages: [],
        message: "주문번호를 알려주세요",
        turnCount: 1,
        maxTurns: 5,
        partial: {
          extracted: { orderId: null, product: "A123" },
          missingFields: ["orderId"],
          collectionRetryCount: 1,
        },
      },
      meta: { interactionType: "ai_conversation" },
      status: "waiting_for_input",
      _resumeState: { partialResult: {}, turnCount: 1 },
    };
    const snapshot = extractIeSnapshot(raw);
    expect(snapshot?.inProgress).toBe(true);
    expect(snapshot?.fields).toEqual({ orderId: null, product: "A123" });
    expect(snapshot?.retry).toEqual({ count: 1, max: 3 });
  });
});

describe("unwrapNodeOutput waiting shape (config echo)", () => {
  it("treats config-only waiting shape as structured with config populated", () => {
    const raw = {
      type: "ai_conversation",
      status: "waiting_for_input",
      interactionType: "ai_conversation",
      config: {
        schema: [{ name: "orderId", type: "string", required: true }],
        mode: "multi_turn",
        maxCollectionRetries: 3,
      },
      conversationConfig: { messages: [], turnCount: 0, maxTurns: 10 },
    };
    const u = unwrapNodeOutput(raw);
    expect(u.isStructured).toBe(true);
    expect(u.output).toBeNull();
    expect(u.config).not.toBeNull();
    expect((u.config as Record<string, unknown>).mode).toBe("multi_turn");
    expect(u.status).toBe("waiting_for_input");
  });

  it("still treats completed shape (config + output) as full new shape", () => {
    const raw = {
      config: { schema: [] },
      output: { extracted: {} },
      meta: { model: "gpt-5" },
    };
    const u = unwrapNodeOutput(raw);
    expect(u.isStructured).toBe(true);
    expect(u.output).not.toBeNull();
    expect(u.config).not.toBeNull();
  });
});

describe("isConversationOutput / unwrapNodeOutput regression", () => {
  it("still detects conversation output after metadata shape changes", () => {
    const raw = {
      interactionType: "ai_conversation",
      messages: [{ role: "user", content: "x" }],
      metadata: { model: "gpt-5" },
    };
    expect(isConversationOutput(raw)).toBe(true);
  });

  it("detects waiting shape with config echo as conversation", () => {
    // Regression: when the handler adds `config` to the waiting shape, the
    // unwrapped `output` becomes null. isConversationOutput must still
    // recognise it as a conversation via top-level interactionType/config.
    const raw = {
      type: "ai_conversation",
      status: "waiting_for_input",
      interactionType: "ai_conversation",
      config: { mode: "multi_turn", maxTurns: 10 },
      conversationConfig: {
        message: "",
        messages: [{ role: "user", content: "안녕" }],
        turnCount: 1,
        maxTurns: 10,
      },
    };
    expect(isConversationOutput(raw)).toBe(true);
  });

  it("detects waiting shape without config echo (legacy waiting)", () => {
    const raw = {
      type: "ai_conversation",
      status: "waiting_for_input",
      interactionType: "ai_conversation",
      conversationConfig: { messages: [], turnCount: 0 },
    };
    expect(isConversationOutput(raw)).toBe(true);
  });

  it("detects canonical waiting shape (post-migration persisted outputData)", () => {
    // After CONVENTIONS §4.3 migration, persisted waiting payloads carry
    // `meta.interactionType: 'ai_conversation'` and `output.messages`.
    // No top-level `interactionType` or `conversationConfig`.
    const raw = {
      config: { mode: "multi_turn", maxTurns: 0, maxToolCalls: 100 },
      output: {
        messages: [{ role: "user", content: "안녕" }],
        message: "",
        turnCount: 1,
        maxTurns: 10,
      },
      meta: { interactionType: "ai_conversation" },
      status: "waiting_for_input",
      _resumeState: { messages: [], turnCount: 1 },
    };
    expect(isConversationOutput(raw)).toBe(true);
  });

  it("detects canonical waiting shape via status + output.messages alone", () => {
    // Defensive fallback: even if meta.interactionType is somehow stripped,
    // `status === 'waiting_for_input'` + `output.messages` array is enough.
    const raw = {
      config: { mode: "multi_turn" },
      output: {
        messages: [{ role: "user", content: "x" }],
        message: "",
        turnCount: 1,
      },
      status: "waiting_for_input",
    };
    expect(isConversationOutput(raw)).toBe(true);
  });

  it("passes non-wrapped payload through as legacy", () => {
    const u = unwrapNodeOutput({ response: "hi" });
    expect(u.isStructured).toBe(false);
  });

  it("detects post-Stage-5 ai_agent terminal via output.result.messages + endReason", () => {
    // `output.result.messages` + 화이트리스트 `endReason` 분기 (내부적으로
    // `looksLikeConversationEnd`) — 새 LLM shape 은 모든 것을 `output.result.*`
    // 아래로 감싸고 `meta.interactionType` 을 싣지 않는다.
    const raw = {
      config: { mode: "multi_turn", model: "gpt-5" },
      output: {
        result: {
          response: "bye",
          messages: [
            { role: "user", content: "hi" },
            { role: "assistant", content: "bye" },
          ],
          turnCount: 1,
          endReason: "completed",
        },
      },
      meta: { durationMs: 120, model: "gpt-5", inputTokens: 10 },
      port: "out",
      status: "ended",
    };
    expect(isConversationOutput(raw)).toBe(true);
  });

  // 목록을 여기 베끼지 않고 SoT(`@workflow/ai-end-reason`) 를 순회한다 — 베낀
  // 목록은 이 계열 회귀의 진원지였다(근거는 `isConversationOutput` JSDoc §Stage 5
  // 이후 종결 + spec/conventions/conversation-thread.md §9.9 Inv-8). 순회하면
  // 패키지 유니온에 값이 추가될 때 이 테스트가 자동으로 그 값까지 검증한다.
  it("accepts every unified endReason as a conversation terminal", () => {
    for (const endReason of CONVERSATION_END_REASONS) {
      const raw = {
        config: {},
        output: {
          result: {
            messages: [{ role: "user", content: "x" }],
            endReason,
            turnCount: 1,
          },
        },
        meta: { model: "m" },
      };
      expect(isConversationOutput(raw)).toBe(true);
    }
  });

  it("rejects non-conversation shapes that happen to carry a result key", () => {
    // A plain Information Extractor single-turn (no messages, no endReason)
    // should not be mistaken for a conversation.
    const raw = {
      config: {},
      output: { result: { extracted: { orderNumber: "ORD-1" } } },
      meta: { model: "gpt-5" },
    };
    expect(isConversationOutput(raw)).toBe(false);
  });

  it("rejects result.messages when endReason is outside the CONVERSATION_END_REASONS whitelist", () => {
    // Negative path for `looksLikeConversationEnd`. The prior test above only
    // confirms every *whitelisted* endReason is accepted (positive-only); it
    // never exercises the whitelist's actual reason to exist — rejecting an
    // unrecognised endReason so a malformed/unknown terminal state isn't
    // mistaken for a real conversation. `hasResultMessages` alone must not be
    // sufficient.
    const raw = {
      config: {},
      output: {
        result: {
          messages: [{ role: "user", content: "x" }],
          endReason: "bogus_value",
          turnCount: 1,
        },
      },
      meta: { model: "m" },
    };
    expect(isConversationOutput(raw)).toBe(false);
  });

  it("rejects result.messages when the endReason key is absent entirely", () => {
    // 위 테스트가 "화이트리스트에 없는 **값**" 을 고정한다면, 이 테스트는
    // "`endReason` **키 자체가 없는**" 경우를 고정한다. 둘은 다른 mutation 을
    // 잡는다.
    //
    // 지키는 대상은 `typeof endReason === "string"` conjunct 의 *존재* 가 아니다
    // — 그 conjunct 단순 삭제는 런타임 동작이 완전히 동일하고(화이트리스트가
    // `ReadonlySet<string>` 이라 비-string 은 멤버가 될 수 없다) 대신 타입 검사가
    // 막으므로 애초에 머지되지 않는다. 실제 위험은 **키 부재의 의미를 바꾸는
    // 리팩터**다 — 기본값 주입이나 조건 반전으로, 그때 위 `bogus_value` 테스트는
    // 여전히 green 인 채 "endReason 없는 종결" 이 조용히 대화로 오분류된다.
    //
    // 어떤 변형이 어느 테스트를 red 로 만드는지의 실측 표는 plan 문서
    // `output-shape-comment-followups.md` §mutation 실측 이 SoT 다(라이프사이클상
    // `plan/in-progress/` → `plan/complete/` 로 이동). 여기 옮겨 적지 않는다.
    //
    // 고립 조건 — `output.result.messages` 외 다른 분기는 전부 거짓:
    //  - top-level `interactionType`/`conversationConfig` 부재
    //  - `output.messages` 부재 (첫 OR-분기·waiting 분기 차단)
    //  - `output.interactionType`/`meta.interactionType` 부재
    //  - `output.conversationConfig` 부재
    //  - `status` 키 부재
    //  - `result.endReason`·`output.endReason` **둘 다 키 자체가 없음**
    const raw = {
      config: {},
      output: {
        result: {
          messages: [{ role: "user", content: "x" }],
          turnCount: 1,
        },
      },
      meta: { model: "m" },
    };
    expect(isConversationOutput(raw)).toBe(false);
  });

  it("detects a terminal whose endReason sits at output.endReason, not result.endReason", () => {
    // `endReason` 은 `result.endReason` 을 먼저 보고 없으면 `output.endReason` 으로
    // 내려가는 2단 조회다(내부적으로 `result?.endReason ?? output.endReason`).
    // 그 **fallback 단** 을 단독 고립한다 — `result.messages` 는 있는데 종결 사유가
    // 한 단계 위에 실린 마이그레이션 이전 페이로드가 이 경로로 들어온다.
    //
    // 이 fixture 가 없으면 fallback 을 통째로 지워도 전 테스트가 green 이었다
    // — 타입 검사도 통과하므로 실제로 머지될 수 있는 mutation 이다. 대화 UI
    // 게이트에서 살아남는 mutation 은 곧 미리보기 소실 경로이므로 닫는다.
    // 실측 근거는 plan 문서 `output-shape-comment-followups.md` §측정 1b.
    //
    // 고립 조건:
    //  - `result.endReason` **부재** → fallback 을 타야만 판정이 성립
    //  - top-level `interactionType`/`conversationConfig` 부재
    //  - `output.messages` 부재 (첫 OR-분기·waiting 분기 차단)
    //  - `output.interactionType`/`meta.interactionType` 부재
    //  - `output.conversationConfig` 부재
    //  - `status` 키 부재
    const raw = {
      config: {},
      output: {
        endReason: "completed",
        result: {
          messages: [{ role: "user", content: "x" }],
          turnCount: 1,
        },
      },
      meta: { model: "m" },
    };
    expect(isConversationOutput(raw)).toBe(true);
  });

  it("prefers result.endReason over output.endReason when both are present", () => {
    // 위 테스트가 fallback 단의 **존재** 를 고정한다면, 이 테스트는 그 2단 조회의
    // **우선순위** 를 고정한다. 둘 다 있으면 `result` 쪽이 그 종결의 정본이다.
    //
    // 이 fixture 가 없으면 `??` 좌우를 뒤바꿔도 전 테스트가 green 이었다(타입 검사도
    // 통과 → 머지 가능). 실측 근거는 plan 문서 §측정 1c.
    //
    // 고립 조건:
    //  - `result.endReason` **화이트리스트 밖 값** + `output.endReason`
    //    **화이트리스트 값** 을 동시 배치 → 방향이 관측 가능해진다. 현재 순서면
    //    무효값이 이겨 `false`, 역전되면 유효값이 이겨 `true`
    //  - `result.messages` 존재 → 종결 분기 자체는 성립(이 guard 로 가려지지 않음)
    //  - top-level `interactionType`/`conversationConfig` 부재
    //  - `output.messages` 부재 (첫 OR-분기·waiting 분기 차단)
    //  - `output.interactionType`/`meta.interactionType` 부재
    //  - `output.conversationConfig` 부재
    //  - `status` 키 부재
    const raw = {
      config: {},
      output: {
        endReason: "completed",
        result: {
          messages: [{ role: "user", content: "x" }],
          endReason: "bogus_value",
          turnCount: 1,
        },
      },
      meta: { model: "m" },
    };
    expect(isConversationOutput(raw)).toBe(false);
  });

  // 아래 3개는 OR-체인의 각 분기를 **다른 분기와 겹치지 않게** 고립시킨다.
  // 위의 기존 케이스들은 여러 분기를 동시에 참으로 만들어서, 분기 하나를 통째로
  // 지워도 green 을 유지했다 (mutation 무방비). 각 fixture 는 의도한 분기 하나만
  // 참이고 나머지는 전부 거짓이라, 그 분기를 지우면 이 테스트만 red 가 된다.
  it("detects conversation via output.interactionType alone (meta carries no interactionType)", () => {
    // `output.messages` 배열 + `output.interactionType` 대화형 조합만 참
    // (내부적으로 `hasLegacyMessages && outputInteraction`). 고립 조건 —
    // 다른 분기를 참으로 만들 필드를 전부 비운다:
    //  - top-level `interactionType`/`conversationConfig` 부재 → 최상위 게이트 통과
    //  - `meta.interactionType` 부재
    //  - `output.conversationConfig` 부재
    //  - `output.result` 부재
    //  - `status` 키 부재
    const raw = {
      config: { mode: "multi_turn" },
      output: {
        interactionType: "ai_conversation",
        messages: [{ role: "user", content: "hi" }],
      },
      meta: { model: "gpt-5" },
    };
    expect(isConversationOutput(raw)).toBe(true);
  });

  it("detects conversation via nested output.conversationConfig alone (no status, no messages)", () => {
    // `output.conversationConfig` 존재만 참 (내부적으로 `hasConvConfig`).
    // 고립 조건: top-level 이 아니라 **봉투의 `output` 안에 중첩된** 형태 —
    // 최상위 게이트가 잡지 못하므로 이 분기가 유일한 참 경로다.
    //  - `output.messages` 부재 → 첫 OR-분기 차단
    //  - `output.result` 부재
    //  - `status` 키 부재
    const raw = {
      config: { mode: "multi_turn" },
      output: {
        conversationConfig: {
          message: "무엇을 도와드릴까요?",
          turnCount: 1,
        },
      },
      meta: { model: "gpt-5" },
    };
    expect(isConversationOutput(raw)).toBe(true);
  });

  it("detects conversation via output.messages + meta.interactionType without status", () => {
    // `output.messages` 배열 + `meta.interactionType` 대화형 조합만 참
    // (내부적으로 `hasLegacyMessages && metaInteraction`). 위쪽의 "canonical
    // waiting shape" 케이스는 `status: 'waiting_for_input'` 을 함께 실어서
    // `status` + `output.messages` 분기도 동시에 참이 됐다 — 그래서 이 OR-분기를
    // 지워도 green 이었다. 여기서는 `status` 키 자체를 생략해 분리한다.
    //  - `output.interactionType` 부재
    //  - `output.conversationConfig` 부재
    //  - `output.result` 부재
    const raw = {
      config: { mode: "multi_turn" },
      output: {
        messages: [{ role: "user", content: "hi" }],
        message: "",
        turnCount: 1,
      },
      meta: { interactionType: "ai_conversation" },
    };
    expect(isConversationOutput(raw)).toBe(true);
  });

  // 아래 4개는 위 3개와 같은 mutation-격리 원칙을 나머지 guard 4곳에 확장한다
  // (20_06_14 리뷰 testing 리뷰어가 실측으로 발견한 이월 갭): 최상위 게이트의
  // `conversationConfig` OR-disjunct 1곳 + AND-guard 3곳. 뒤의 3개는 음성(reject)
  // 케이스로, 각 AND-guard 를 제거하면 fixture 가 잘못 true 가 되므로 그때 red 로
  // 전환된다. 주석은 소스 변수명이 아니라 **페이로드 필드의 존재/부재**로 서술해,
  // 내부 변수명이 바뀌어도 stale 해지지 않게 한다.

  it("detects conversation via bare top-level conversationConfig (config present, no top-level interactionType, no output key)", () => {
    // 최상위 게이트 두 번째 disjunct(top-level `conversationConfig` 존재) 단독 참.
    // 고립: top-level `interactionType` 없음 → 첫 disjunct 거짓. 이 disjunct 로
    // 최상위 게이트에서 조기 반환되므로 이하 canonical 블록은 애초에 평가되지 않는다.
    const raw = {
      config: { mode: "multi_turn" },
      conversationConfig: { message: "hi", turnCount: 1 },
    };
    expect(isConversationOutput(raw)).toBe(true);
  });

  it("rejects output.interactionType when output.messages is absent (guards the messages-array requirement)", () => {
    // 첫 OR-항의 `messages 배열 존재` AND-guard 를 지키는 음성 케이스.
    // `output.interactionType` 는 대화형이지만 `output.messages` 배열이 없으므로
    // false 여야 한다. guard 를 제거하면 interactionType 만으로 true 가 되어 red.
    const raw = {
      config: {},
      output: { interactionType: "ai_conversation" },
      meta: { model: "m" },
    };
    expect(isConversationOutput(raw)).toBe(false);
  });

  it("rejects a whitelisted endReason without result.messages (guards the terminal-messages requirement)", () => {
    // 화이트리스트 `endReason` 매치 + `output.result.messages` 부재 조합의
    // AND-guard 음성 케이스 (내부적으로 `looksLikeConversationEnd`). 화이트리스트
    // endReason 만 있고 `output.result.messages` 가 없으므로 false 여야 한다 —
    // `result.messages 존재` guard 제거 시 endReason 매치만으로 true 가 되어 red.
    const raw = {
      config: {},
      output: { result: { endReason: "completed" } },
      meta: { model: "m" },
    };
    expect(isConversationOutput(raw)).toBe(false);
  });

  it("rejects waiting_for_input status alone without output.messages (e.g. a form/buttons waiting node)", () => {
    // `status === 'waiting_for_input'` + `output.messages` 부재 조합의 AND-guard
    // 음성 케이스 (내부적으로 `isCanonicalWaiting`) — 넷 중 실무 영향이 가장 크다.
    // form/buttons/ai_form_render 대기 노드도 `status: 'waiting_for_input'` 을
    // 갖지만 `output.messages` 배열은 없다. `output.messages 존재` guard 가
    // 사라지면 이런 폼/버튼 대기 노드가 대화 미리보기로 오분류된다.
    const raw = {
      config: { mode: "form" },
      output: { fields: { name: "bob" } },
      status: "waiting_for_input",
    };
    expect(isConversationOutput(raw)).toBe(false);
  });
});
