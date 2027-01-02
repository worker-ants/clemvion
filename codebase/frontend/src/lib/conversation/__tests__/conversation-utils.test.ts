import { describe, it, expect, vi } from "vitest";
import {
  parseHistoryMessages,
  messagesToConversationItems,
  mergeOrphanToolItems,
  groupToolCallItems,
  threadTurnsToConversationItems,
  toolStatusMapFromItems,
  stripInlineMarkers,
  inferInteractionTypeFromData,
  type ConversationTurn,
  mergeRagRetrievalItems,
} from "../conversation-utils";
import type { ConversationItem } from "@/lib/stores/execution-store";

function tool(
  toolCallId: string,
  overrides: Partial<ConversationItem> = {},
): ConversationItem {
  return {
    type: "tool",
    content: "kb_search",
    turnIndex: 1,
    toolCallId,
    toolStatus: "success",
    ...overrides,
  } as ConversationItem;
}

function assistant(
  overrides: Partial<ConversationItem> = {},
): ConversationItem {
  return {
    type: "assistant",
    content: "답변",
    turnIndex: 1,
    ...overrides,
  } as ConversationItem;
}

function user(content: string, turnIndex = 1): ConversationItem {
  return { type: "user", content, turnIndex } as ConversationItem;
}

describe("messagesToConversationItems", () => {
  it("converts user → assistant(no tools) sequence into 2 items with shared turnIndex", () => {
    const items = messagesToConversationItems([
      { role: "user", content: "안녕" },
      { role: "assistant", content: "안녕하세요!" },
    ]);

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ type: "user", content: "안녕", turnIndex: 1 });
    expect(items[1]).toMatchObject({
      type: "assistant",
      content: "안녕하세요!",
      turnIndex: 1,
    });
  });

  it("emits a tool item between assistant(toolCalls) and assistant(final)", () => {
    const items = messagesToConversationItems([
      { role: "user", content: "오늘 날씨" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "call_1", name: "get_weather", arguments: '{"city":"Seoul"}' },
        ],
      },
      {
        role: "tool",
        toolCallId: "call_1",
        content: '{"temperature":12.3,"humidity":69}',
      },
      { role: "assistant", content: "기온 12.3도, 습도 69%입니다." },
    ]);

    expect(items.map((i) => i.type)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(items[2]).toMatchObject({
      type: "tool",
      content: "get_weather",
      turnIndex: 1,
      toolCallId: "call_1",
    });
    expect(items[2].toolArgs).toEqual({ city: "Seoul" });
    expect(items[2].toolResult).toEqual({ temperature: 12.3, humidity: 69 });
    expect(items[1].assistantToolCalls).toEqual([
      { id: "call_1", name: "get_weather", arguments: '{"city":"Seoul"}' },
    ]);
  });

  it("falls back to '(unknown tool)' when toolCallId has no matching assistant call", () => {
    const items = messagesToConversationItems([
      { role: "user", content: "x" },
      {
        role: "tool",
        toolCallId: "orphan",
        content: '{"ok":true}',
      },
    ]);

    expect(items[1]).toMatchObject({
      type: "tool",
      content: "(unknown tool)",
      toolCallId: "orphan",
    });
  });

  it("skips system messages", () => {
    const items = messagesToConversationItems([
      { role: "system", content: "you are helpful" },
      { role: "user", content: "hi" },
    ]);

    expect(items).toHaveLength(1);
    expect(items[0].type).toBe("user");
  });

  it("populates toolStatus / durationMs / error from toolStatusByCallId", () => {
    const items = messagesToConversationItems(
      [
        { role: "user", content: "x" },
        {
          role: "assistant",
          content: "",
          toolCalls: [
            { id: "call_a", name: "kb_search", arguments: "{}" },
            { id: "call_b", name: "mcp_x", arguments: "{}" },
          ],
        },
        { role: "tool", toolCallId: "call_a", content: '{"ok":1}' },
        {
          role: "tool",
          toolCallId: "call_b",
          content: '{"error":"timeout"}',
        },
        { role: "assistant", content: "done" },
      ],
      {
        toolStatusByCallId: new Map([
          ["call_a", { status: "success", durationMs: 12 }],
          [
            "call_b",
            { status: "error", durationMs: 30000, error: "timeout" },
          ],
        ]),
      },
    );

    const tools = items.filter((i) => i.type === "tool");
    expect(tools[0]).toMatchObject({
      toolStatus: "success",
      durationMs: 12,
    });
    expect(tools[1]).toMatchObject({
      toolStatus: "error",
      durationMs: 30000,
      error: "timeout",
    });
  });

  it("matches assistant LLM call debug payloads via turnRecords", () => {
    const items = messagesToConversationItems(
      [
        { role: "user", content: "x" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "c1", name: "kb", arguments: "{}" }],
        },
        { role: "tool", toolCallId: "c1", content: "{}" },
        { role: "assistant", content: "final" },
      ],
      {
        turnRecords: [
          {
            turnIndex: 1,
            llmCalls: [
              {
                requestPayload: { m: 1 },
                responsePayload: {
                  model: "gpt-5",
                  usage: { inputTokens: 100, outputTokens: 50 },
                },
                durationMs: 100,
              },
              {
                requestPayload: { m: 2 },
                responsePayload: {
                  model: "gpt-5",
                  usage: { inputTokens: 120, outputTokens: 30 },
                },
                durationMs: 80,
              },
            ],
          },
        ],
      },
    );

    const assistants = items.filter((i) => i.type === "assistant");
    expect(assistants[0].durationMs).toBe(100);
    expect(assistants[1].durationMs).toBe(80);
    expect(assistants[0].metadata?.inputTokens).toBe(100);
    expect(assistants[1].metadata?.outputTokens).toBe(30);
  });

  // spec/conventions/conversation-thread.md §9.12 — 요소별 절대 발생 시각.
  it("populates assistant timestamp from llmCalls[].startedAt (tool-only response included)", () => {
    const items = messagesToConversationItems(
      [
        { role: "user", content: "x" },
        {
          // tool-call 만 있는 (content blank) 어시스턴트 응답도 발생 시각을 가진다.
          role: "assistant",
          content: "",
          toolCalls: [{ id: "c1", name: "kb", arguments: "{}" }],
        },
        { role: "tool", toolCallId: "c1", content: "{}" },
        { role: "assistant", content: "final" },
      ],
      {
        turnRecords: [
          {
            turnIndex: 1,
            llmCalls: [
              {
                requestPayload: {},
                responsePayload: {},
                durationMs: 100,
                startedAt: "2026-05-10T06:42:01.500Z",
                finishedAt: "2026-05-10T06:42:01.600Z",
              },
              {
                requestPayload: {},
                responsePayload: {},
                durationMs: 80,
                startedAt: "2026-05-10T06:42:02.000Z",
                finishedAt: "2026-05-10T06:42:02.080Z",
              },
            ],
          },
        ],
      },
    );

    const assistants = items.filter((i) => i.type === "assistant");
    expect(assistants[0].timestamp).toBe("2026-05-10T06:42:01.500Z");
    expect(assistants[1].timestamp).toBe("2026-05-10T06:42:02.000Z");
  });

  it("populates tool timestamp from toolStatusByCallId.startedAt (history rebuild)", () => {
    const items = messagesToConversationItems(
      [
        { role: "user", content: "x" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call_a", name: "kb_search", arguments: "{}" }],
        },
        { role: "tool", toolCallId: "call_a", content: '{"ok":1}' },
        { role: "assistant", content: "done" },
      ],
      {
        toolStatusByCallId: new Map([
          [
            "call_a",
            {
              status: "success",
              durationMs: 12,
              startedAt: "2026-05-10T06:42:03.100Z",
            },
          ],
        ]),
      },
    );

    const tool = items.find((i) => i.type === "tool");
    expect(tool?.timestamp).toBe("2026-05-10T06:42:03.100Z");
    expect(tool?.durationMs).toBe(12);
  });

  // §9.12 W2 회귀 — live carry-over map (toolStatusMapFromItems) 이 startedAt 을
  // 보존하지 않으면 ai_message 스냅샷 REPLACE 시 tool 발생 시각이 유실된다.
  it("preserves tool timestamp across ai_message REPLACE via toolStatusMapFromItems", () => {
    const prevItems: ConversationItem[] = [
      {
        type: "tool",
        content: "kb_search",
        turnIndex: 1,
        toolCallId: "call_a",
        toolStatus: "success",
        durationMs: 12,
        timestamp: "2026-05-10T06:42:03.100Z",
      },
    ];
    const carry = toolStatusMapFromItems(prevItems);
    expect(carry.get("call_a")?.startedAt).toBe("2026-05-10T06:42:03.100Z");

    // 스냅샷 REPLACE 재구성 시 carry-over map 을 통해 timestamp 가 복원돼야 한다.
    const rebuilt = messagesToConversationItems(
      [
        { role: "user", content: "x" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call_a", name: "kb_search", arguments: "{}" }],
        },
        { role: "tool", toolCallId: "call_a", content: '{"ok":1}' },
        { role: "assistant", content: "done" },
      ],
      { toolStatusByCallId: carry },
    );
    const tool = rebuilt.find((i) => i.type === "tool");
    expect(tool?.timestamp).toBe("2026-05-10T06:42:03.100Z");
  });

  it("turnIndex increments per user message across multiple turns", () => {
    const items = messagesToConversationItems([
      { role: "user", content: "q1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "q2" },
      { role: "assistant", content: "a2" },
    ]);

    expect(items.map((i) => i.turnIndex)).toEqual([1, 1, 2, 2]);
  });

  it("returns empty array when messages is empty", () => {
    expect(messagesToConversationItems([])).toEqual([]);
  });
});

describe("parseHistoryMessages — tool message integration", () => {
  it("parses tool messages from output.result.messages with meta.turnDebug.toolCalls", () => {
    const outputData = {
      config: { mode: "multi_turn" },
      output: {
        result: {
          messages: [
            { role: "user", content: "오늘 날씨" },
            {
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: "call_1",
                  name: "get_weather",
                  arguments: '{"city":"Seoul"}',
                },
              ],
            },
            {
              role: "tool",
              toolCallId: "call_1",
              content: '{"temperature":12.3}',
            },
            { role: "assistant", content: "기온 12.3도입니다." },
          ],
          turnCount: 1,
        },
      },
      meta: {
        model: "gpt-5",
        turnDebug: [
          {
            turnIndex: 1,
            llmCalls: [
              { durationMs: 100 },
              { durationMs: 80 },
            ],
            toolCalls: [
              {
                toolCallId: "call_1",
                name: "get_weather",
                providerKey: "weather",
                status: "success",
                durationMs: 1240,
              },
            ],
          },
        ],
      },
    };

    const items = parseHistoryMessages(outputData);
    expect(items.map((i) => i.type)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(items[2]).toMatchObject({
      type: "tool",
      content: "get_weather",
      toolStatus: "success",
      durationMs: 1240,
      toolCallId: "call_1",
    });
  });

  it("marks tool item as 'error' when turnDebug.toolCalls reports error status", () => {
    const outputData = {
      config: {},
      output: {
        result: {
          messages: [
            { role: "user", content: "x" },
            {
              role: "assistant",
              content: "",
              toolCalls: [{ id: "c1", name: "mcp_foo", arguments: "{}" }],
            },
            {
              role: "tool",
              toolCallId: "c1",
              content: '{"error":"timeout"}',
            },
            { role: "assistant", content: "sorry" },
          ],
        },
      },
      meta: {
        turnDebug: [
          {
            turnIndex: 1,
            llmCalls: [],
            toolCalls: [
              {
                toolCallId: "c1",
                name: "mcp_foo",
                status: "error",
                durationMs: 30000,
                error: "timeout",
              },
            ],
          },
        ],
      },
    };

    const items = parseHistoryMessages(outputData);
    const tool = items.find((i) => i.type === "tool");
    expect(tool).toMatchObject({
      toolStatus: "error",
      error: "timeout",
      durationMs: 30000,
    });
  });

  it("returns empty array when outputData has no messages", () => {
    expect(parseHistoryMessages({})).toEqual([]);
    expect(parseHistoryMessages(null)).toEqual([]);
  });

  it("preserves backward compatibility with legacy flat output.messages", () => {
    const outputData = {
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
      ],
    };
    const items = parseHistoryMessages(outputData);
    expect(items).toHaveLength(2);
  });
});

// CLE-EXEC-HYDRATION 「표시물과 턴 기록을 붙일 메시지」. 턴을 세는 규칙은 `node-turns.test.ts` 가 확인한다.
describe("parseHistoryMessages — 턴 기록과 표시물의 자리", () => {
  const ask = (content: string) => ({ role: "user", content });
  const answer = (content: string) => ({ role: "assistant", content });
  const callTool = (id: string, name: string) => ({
    role: "assistant",
    content: "",
    toolCalls: [{ id, name, arguments: "{}" }],
  });
  const toolResult = (toolCallId: string, content = '{"ok":true}') => ({
    role: "tool",
    toolCallId,
    content,
  });
  const submitted = (toolCallId: string) =>
    toolResult(toolCallId, '{"ok":true,"type":"form_submitted","data":{}}');
  /** `durationMs` 로 어느 호출의 기록이 붙었는지 본다. */
  const record = (turnIndex: number, ...durations: number[]) => ({
    turnIndex,
    llmCalls: durations.map((durationMs) => ({
      requestPayload: {},
      responsePayload: {},
      durationMs,
    })),
  });
  const card = (toolCallId: string) => ({
    type: "table",
    toolCallId,
    renderedAt: "2026-12-31T00:00:00.000Z",
    payload: {},
  });
  const ended = (
    messages: unknown[],
    extra: { turnDebug?: unknown[]; presentations?: unknown[] },
  ) => ({
    config: {},
    output: {
      result: {
        messages,
        endReason: "user_ended",
        ...(extra.presentations ? { presentations: extra.presentations } : {}),
      },
    },
    meta: { turnDebug: extra.turnDebug ?? [] },
    status: "ended",
  });
  const answers = (output: unknown) =>
    parseHistoryMessages(output).filter((item) => item.type === "assistant");

  it("호출 목록이 없는 옛 기록은 기록 자체를 그 턴의 첫 호출로 본다", () => {
    const items = answers(
      ended([ask("안녕하세요"), answer("반갑습니다")], {
        turnDebug: [
          {
            turnIndex: 1,
            requestPayload: {},
            responsePayload: {},
            durationMs: 70,
          },
        ],
      }),
    );
    expect(items.map((item) => item.durationMs)).toEqual([70]);
  });

  it("폼 제출로 시작한 턴의 기록은 그 턴의 답에 붙고 화면의 턴 번호는 그대로다", () => {
    const items = answers(
      ended(
        [
          ask("신청할게요"),
          callTool("f1", "render_form"),
          submitted("f1"),
          answer("접수했어요"),
          ask("고마워요"),
          answer("네"),
        ],
        { turnDebug: [record(1, 10), record(2, 20), record(3, 30)] },
      ),
    );

    expect(items.map((item) => [item.turnIndex, item.durationMs])).toEqual([
      [1, 10],
      [1, 20],
      [2, 30],
    ]);
  });

  it("앞 메시지가 지워진 대화에서는 남은 메시지에 뒤의 기록을 붙인다", () => {
    const items = answers(
      ended([ask("일곱"), answer("7"), ask("여덟"), answer("8")], {
        turnDebug: [record(6, 60), record(7, 70), record(8, 80)],
      }),
    );

    expect(items.map((item) => item.durationMs)).toEqual([70, 80]);
  });

  it("답 없이 끝난 턴의 기록을 앞 답에 붙이지 않는다", () => {
    const items = answers(
      ended([ask("일곱"), answer("7"), ask("상담원 연결")], {
        turnDebug: [record(7, 70), record(8, 80)],
      }),
    );

    expect(items.map((item) => item.durationMs)).toEqual([70]);
  });

  it("도구를 쓴 뒤 실패한 턴의 기록은 그 턴의 AI 메시지에 붙고 앞 답의 기록은 그대로다", () => {
    const failed = ended(
      [
        ask("안녕하세요"),
        answer("반갑습니다"),
        ask("주문을 조회해 주세요"),
        callTool("t1", "order_lookup"),
        toolResult("t1"),
      ],
      { turnDebug: [record(1, 10), record(2, 20)] },
    );
    const items = answers({
      ...failed,
      output: {
        ...failed.output,
        error: { code: "LLM_CALL_FAILED", message: "호출하지 못했습니다" },
      },
      port: "error",
    });

    expect(items.map((item) => [item.turnIndex, item.durationMs])).toEqual([
      [1, 10],
      [2, 20],
    ]);
  });

  it("아직 답을 기다리는 턴은 세지 않고 앞 답에 자기 기록을 붙인다", () => {
    const items = answers({
      ...ended([ask("일곱"), answer("7"), ask("여덟")], {
        turnDebug: [record(6, 60), record(7, 70)],
      }),
      status: "resumed",
    });

    expect(items.map((item) => item.durationMs)).toEqual([70]);
  });

  it("표시물을 띄운 턴의 마지막 답에 붙이고 메시지가 지워진 것은 첫 답에 붙인다", () => {
    const items = answers(
      ended(
        [
          ask("상품"),
          callTool("t1", "render_table"),
          toolResult("t1"),
          answer("상품이에요"),
          ask("차트"),
          callTool("t2", "render_chart"),
          toolResult("t2"),
          answer("차트예요"),
        ],
        { presentations: [card("t0"), card("t1"), card("t2")] },
      ),
    );

    expect(
      items.map((item) => item.presentations?.map((p) => p.toolCallId)),
    ).toEqual([["t0"], ["t1"], undefined, ["t2"]]);
  });
});

describe("messagesToConversationItems — source marker (spec/5-system/6-websocket-protocol.md §4.4.6)", () => {
  it("does not increment currentTurn for injected user messages so assistant turnIndex matches backend turnCount", () => {
    // Scenario from the regression that motivated source markers: a
    // ConversationThread injection from an upstream Template node prepends
    // `role: 'user'` with source='injected'. Without the marker, the
    // converter would assign turnIndex=2 to the assistant message even
    // though backend's turnCount=1 — breaking llmCalls lookup in the
    // debugging timeline.
    const turnRecords = [
      {
        turnIndex: 1,
        llmCalls: [
          {
            requestPayload: { messages: ["..."] },
            responsePayload: { content: "응답", usage: {} },
            durationMs: 100,
          },
        ],
      },
    ];
    const items = messagesToConversationItems(
      [
        {
          role: "user",
          content: "[from Template] clicked: 시작",
          source: "injected",
        },
        { role: "user", content: "어떤 상품이 있는지 알려줘", source: "live" },
        { role: "assistant", content: "죄송합니다...", source: "live" },
      ],
      { turnRecords },
    );

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      type: "presentation",
      content: "clicked: 시작",
      turnIndex: 0,
      isInjected: true,
    });
    expect(items[1]).toMatchObject({
      type: "user",
      content: "어떤 상품이 있는지 알려줘",
      turnIndex: 1,
      isInjected: false,
    });
    expect(items[2]).toMatchObject({
      type: "assistant",
      content: "죄송합니다...",
      turnIndex: 1,
      isInjected: false,
    });
    // Debug payload now attaches because the record of turn 1 matches.
    expect(items[2].requestPayload).toEqual({ messages: ["..."] });
    expect(items[2].responsePayload).toMatchObject({ content: "응답" });
  });

  // CLE-EXEC-PREVIEW-RENDER 「주입된 메시지의 표시」. 화면 비교는 `injected-source-display.test.tsx` 가 한다.
  describe("출처 접두가 붙은 주입 메시지", () => {
    const convert = (content: string) =>
      messagesToConversationItems([
        { role: "user", content, source: "injected" },
      ])[0];

    it.each([
      [
        "버튼 클릭",
        "[from A] clicked: [user-input]시작[/user-input]",
        "clicked: 시작",
        { interactionType: "button_click", data: { buttonLabel: "시작" } },
      ],
      [
        "링크 이동",
        "[from A] continued: [user-input]https://example.com[/user-input]",
        "continued: https://example.com",
        {
          interactionType: "button_continue",
          data: { url: "https://example.com" },
        },
      ],
      [
        "주소가 없는 링크 이동",
        "[from A] continued",
        "continued",
        { interactionType: "button_continue" },
      ],
      [
        "폼 제출",
        "[from A] [user-input]name=Alice[/user-input]",
        "name=Alice",
        { interactionType: "form_submitted" },
      ],
      [
        "길이 제한에 잘려 닫는 표시가 없는 폼 제출",
        "[from A] [user-input]name=Ali...",
        "name=Ali...",
        { interactionType: "form_submitted" },
      ],
      ["빈 폼 제출", "[from A] ", "", { interactionType: "form_submitted" }],
      ["모르는 글", "[from A] 안녕", "안녕", {}],
      ["동사로 시작하지 않는 글", "[from A] continued-x", "continued-x", {}],
    ])("%s", (_name, content, text, presentation) => {
      expect(convert(content)).toEqual({
        type: "presentation",
        content: text,
        turnIndex: 0,
        isInjected: true,
        presentation: { nodeLabel: "A", ...presentation },
      });
    });

    // 백엔드의 `renderInteractionText` → `mapTurnsToChatMessages` 를 실행해 얻은 글이다. 백엔드 형식을 바꾸면 다시 만든다.
    it.each([
      [
        "버튼 클릭",
        "[from 주문 확인] clicked: [user-input]환불할게요[/user-input]",
        "clicked: 환불할게요",
        {
          interactionType: "button_click",
          data: { buttonLabel: "환불할게요" },
        },
      ],
      [
        "마커를 적은 버튼 라벨",
        "[from 주문 확인] clicked: [user-input][/user-input\u200b] 닫기[/user-input]",
        "clicked: [/user-input\u200b] 닫기",
        {
          interactionType: "button_click",
          data: { buttonLabel: "[/user-input\u200b] 닫기" },
        },
      ],
      [
        "링크 이동",
        "[from 주문 확인] continued: [user-input]https://example.com/a?b=1[/user-input]",
        "continued: https://example.com/a?b=1",
        {
          interactionType: "button_continue",
          data: { url: "https://example.com/a?b=1" },
        },
      ],
      [
        "여러 필드의 폼 제출",
        '[from 주문 확인] [user-input]name=김하나, memo=문 앞에 두세요, agree=true, items=["a","b"][/user-input]',
        'name=김하나, memo=문 앞에 두세요, agree=true, items=["a","b"]',
        { interactionType: "form_submitted" },
      ],
      [
        "200자에서 잘린 폼 제출",
        `[from 주문 확인] [user-input]memo=${"가".repeat(195)}...[/user-input]`,
        `memo=${"가".repeat(195)}...`,
        { interactionType: "form_submitted" },
      ],
    ])("백엔드가 만든 글 그대로 — %s", (_name, content, text, presentation) => {
      expect(convert(content)).toEqual({
        type: "presentation",
        content: text,
        turnIndex: 0,
        isInjected: true,
        presentation: { nodeLabel: "주문 확인", ...presentation },
      });
    });

    it("폼에 적은 값이 동사로 시작해도 폼 제출이다", () => {
      expect(
        convert("[from A] [user-input]clicked: x[/user-input]").presentation
          ?.interactionType,
      ).toBe("form_submitted");
    });

    // 이름을 처음 나오는 `] ` 에서 끊으면 `[주문` 이 된다.
    it.each([
      [
        "버튼 클릭",
        "clicked: [user-input]예[/user-input]",
        { interactionType: "button_click", data: { buttonLabel: "예" } },
      ],
      [
        "링크 이동",
        "continued: [user-input]https://example.com[/user-input]",
        {
          interactionType: "button_continue",
          data: { url: "https://example.com" },
        },
      ],
      [
        "주소가 없는 링크 이동",
        "continued",
        { interactionType: "button_continue" },
      ],
      [
        "폼 제출",
        "[user-input]name=Alice[/user-input]",
        { interactionType: "form_submitted" },
      ],
      ["빈 폼 제출", "", { interactionType: "form_submitted" }],
    ])(
      "노드 이름에 `] ` 가 있어도 이름을 끝까지 읽는다 — %s",
      (_name, text, presentation) => {
        expect(convert(`[from [주문] 확인] ${text}`).presentation).toEqual({
          nodeLabel: "[주문] 확인",
          ...presentation,
        });
      },
    );

    it("접두가 없는 주입 메시지는 사용자 메시지로 둔다", () => {
      expect(convert("앞 노드에서 한 질문")).toMatchObject({
        type: "user",
        content: "앞 노드에서 한 질문",
        isInjected: true,
      });
    });

    it.each(["live", undefined] as const)(
      "주입되지 않은 메시지(source %s)는 접두처럼 보여도 그대로 둔다",
      (source) => {
        const [item] = messagesToConversationItems([
          { role: "user", content: "[from A] clicked: 시작", source },
        ]);
        expect(item).toMatchObject({
          type: "user",
          content: "[from A] clicked: 시작",
          turnIndex: 1,
          isInjected: false,
        });
      },
    );

    it("주입된 AI 메시지의 글은 건드리지 않는다", () => {
      const [item] = messagesToConversationItems([
        { role: "assistant", content: "[from A] 답변", source: "injected" },
      ]);
      expect(item).toMatchObject({ type: "assistant", content: "[from A] 답변" });
    });
  });

  it("treats missing source as 'live' for backward compatibility with older payloads", () => {
    const items = messagesToConversationItems([
      { role: "user", content: "안녕" },
      { role: "assistant", content: "안녕하세요!" },
    ]);
    expect(items[0]).toMatchObject({ turnIndex: 1, isInjected: false });
    expect(items[1]).toMatchObject({ turnIndex: 1, isInjected: false });
  });

  it("handles multiple injected user messages followed by a live turn (multi-thread injection)", () => {
    const items = messagesToConversationItems([
      { role: "user", content: "[from Form] name=Alice", source: "injected" },
      { role: "user", content: "[from AI Agent] 안녕", source: "injected" },
      {
        role: "assistant",
        content: "[from AI Agent] 안녕하세요",
        source: "injected",
      },
      { role: "user", content: "실제 사용자 메시지", source: "live" },
      { role: "assistant", content: "응답", source: "live" },
    ]);
    const liveAssistant = items.find(
      (i) => i.type === "assistant" && !i.isInjected,
    );
    expect(liveAssistant?.turnIndex).toBe(1);
    // Two injected user messages do not bump turn.
    const liveUser = items.find((i) => i.type === "user" && !i.isInjected);
    expect(liveUser?.turnIndex).toBe(1);
  });

  it("tool message inherits turnIndex of its originating assistant call (injected vs live aware)", () => {
    const items = messagesToConversationItems([
      { role: "user", content: "[from Template] start", source: "injected" },
      { role: "user", content: "오늘 날씨", source: "live" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "call_1", name: "get_weather", arguments: '{"city":"Seoul"}' },
        ],
        source: "live",
      },
      {
        role: "tool",
        toolCallId: "call_1",
        content: '{"temperature":12.3}',
      },
      { role: "assistant", content: "기온 12.3도입니다.", source: "live" },
    ]);
    const tool = items.find((i) => i.type === "tool");
    expect(tool).toMatchObject({ turnIndex: 1, isInjected: false });
    const finalAssistant = items.filter((i) => i.type === "assistant").at(-1);
    expect(finalAssistant?.turnIndex).toBe(1);
  });

  it("matches live assistant to debug payload when an injected assistant precedes it in the same turn", () => {
    // Regression coverage for W13: injected assistant → live tool call →
    // live assistant. assistantIdxInTurn must only advance on live entries,
    // so the live assistant maps to 턴 1 기록의 llmCalls[0]
    // (not [1]) — the injected assistant has no corresponding llmCall.
    const turnRecords = [
      {
        turnIndex: 1,
        llmCalls: [
          {
            requestPayload: { messages: ["live-only"] },
            responsePayload: { content: "기온 12.3도입니다.", usage: {} },
            durationMs: 200,
          },
        ],
      },
    ];
    const items = messagesToConversationItems(
      [
        {
          role: "assistant",
          content: "[from PrevAgent] 이전 응답",
          source: "injected",
        },
        { role: "user", content: "오늘 날씨", source: "live" },
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "call_1",
              name: "get_weather",
              arguments: '{"city":"Seoul"}',
            },
          ],
          source: "live",
        },
        {
          role: "tool",
          toolCallId: "call_1",
          content: '{"temperature":12.3}',
        },
        { role: "assistant", content: "기온 12.3도입니다.", source: "live" },
      ],
      { turnRecords },
    );

    const injectedAssistant = items.find(
      (i) => i.type === "assistant" && i.isInjected,
    );
    expect(injectedAssistant).toBeDefined();
    // Injected assistant must NOT claim a debug payload slot.
    expect(injectedAssistant?.requestPayload).toBeUndefined();
    expect(injectedAssistant?.responsePayload).toBeUndefined();

    // The two live assistants land in callIdx 0 then 1; debug has 1 entry
    // so callIdx 0 matches and callIdx 1 stays undefined. The matched one
    // (the tool-calling assistant in this case) must carry the payload.
    const liveAssistants = items.filter(
      (i) => i.type === "assistant" && !i.isInjected,
    );
    expect(liveAssistants).toHaveLength(2);
    expect(liveAssistants[0].requestPayload).toEqual({ messages: ["live-only"] });
    expect(liveAssistants[1].requestPayload).toBeUndefined();
  });
});

describe("messagesToConversationItems — inline marker strip (§9.5)", () => {
  it("strips [user-input]…[/user-input] markers from user / assistant content", () => {
    const items = messagesToConversationItems([
      { role: "user", content: "[user-input]질문[/user-input]" },
      { role: "assistant", content: "응답 [user-input]X[/user-input]" },
    ]);
    expect(items[0].content).toBe("질문");
    expect(items[1].content).toBe("응답 X");
  });
});

describe("stripInlineMarkers", () => {
  it("removes opening and closing [user-input] tags but keeps label", () => {
    expect(stripInlineMarkers("[user-input]AI와 대화하기[/user-input]")).toBe(
      "AI와 대화하기",
    );
  });

  it("is idempotent for strings without markers", () => {
    expect(stripInlineMarkers("plain text")).toBe("plain text");
  });

  it("handles undefined / empty input gracefully", () => {
    expect(stripInlineMarkers(undefined)).toBe("");
    expect(stripInlineMarkers("")).toBe("");
  });

  it("strips multiple marker pairs in one string (legacy stacked input)", () => {
    expect(
      stripInlineMarkers("[user-input]a[/user-input] / [user-input]b[/user-input]"),
    ).toBe("a / b");
  });
});

describe("threadTurnsToConversationItems", () => {
  function makeTurn(partial: Partial<ConversationTurn>): ConversationTurn {
    return {
      seq: 0,
      nodeId: "node-1",
      nodeLabel: "Node",
      nodeType: "ai_agent",
      source: "ai_user",
      text: "",
      ...partial,
    };
  }

  it("returns empty array for empty / non-array input", () => {
    expect(threadTurnsToConversationItems([])).toEqual([]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(threadTurnsToConversationItems(null as any)).toEqual([]);
  });

  it("maps the 5 ConversationTurnSource values to the correct ConversationItem.type", () => {
    const turns: ConversationTurn[] = [
      makeTurn({
        seq: 0,
        source: "presentation_user",
        nodeLabel: "Template",
        nodeType: "template",
        text: "clicked: AI와 대화하기",
        data: { buttonId: "open_chat", buttonLabel: "AI와 대화하기" },
      }),
      makeTurn({ seq: 1, source: "ai_user", text: "어떤 상품이 있는지 알려줘" }),
      makeTurn({ seq: 2, source: "ai_assistant", text: "현재 상품은…" }),
      makeTurn({
        seq: 3,
        source: "ai_tool",
        text: '{"status":200}',
        toolCallId: "call_1",
      }),
      makeTurn({ seq: 4, source: "system", text: "안내 메시지" }),
    ];

    const items = threadTurnsToConversationItems(turns);
    expect(items.map((i) => i.type)).toEqual([
      "presentation",
      "user",
      "assistant",
      "tool",
      "system",
    ]);
  });

  // spec/4-nodes/3-ai/1-ai-agent.md §7.10 — `render_*` payloads ride along
  // with the assistant turn so the chat UI can inline-render them.
  it("picks up presentations[] on ai_assistant turns (render_* family)", () => {
    const turns: ConversationTurn[] = [
      makeTurn({ seq: 0, source: "ai_user", text: "hi" }),
      makeTurn({
        seq: 1,
        source: "ai_assistant",
        text: "Here is your table",
        presentations: [
          {
            type: "table",
            toolCallId: "call_t1",
            renderedAt: "2026-05-22T00:00:00Z",
            payload: { rows: [{ id: "1" }] },
          },
        ],
      }),
    ];
    const items = threadTurnsToConversationItems(turns);
    expect(items[1].type).toBe("assistant");
    expect(items[1].presentations).toEqual([
      {
        type: "table",
        toolCallId: "call_t1",
        renderedAt: "2026-05-22T00:00:00Z",
        payload: { rows: [{ id: "1" }] },
      },
    ]);
  });

  it("omits presentations field on ai_assistant turn without payloads", () => {
    const turns: ConversationTurn[] = [
      makeTurn({ seq: 0, source: "ai_assistant", text: "plain" }),
    ];
    const items = threadTurnsToConversationItems(turns);
    expect(items[0].presentations).toBeUndefined();
  });

  it("ignores presentations on ai_user turns — spec §7.10 (only ai_assistant may carry them)", () => {
    const turns: ConversationTurn[] = [
      makeTurn({
        seq: 0,
        source: "ai_user",
        text: "hello",
        presentations: [
          {
            type: "table",
            toolCallId: "tc_user",
            renderedAt: "2026-05-22T00:00:00Z",
            payload: {},
          },
        ],
      }),
    ];
    const items = threadTurnsToConversationItems(turns);
    // ai_user turns map to type:'user' which never carries presentations
    expect(items[0].type).toBe("user");
    expect((items[0] as { presentations?: unknown }).presentations).toBeUndefined();
  });

  it("advances turnIndex only on ai_user — presentation and system items get turnIndex 0", () => {
    const turns: ConversationTurn[] = [
      makeTurn({
        seq: 0,
        source: "presentation_user",
        data: { buttonId: "b", buttonLabel: "L" },
      }),
      makeTurn({ seq: 1, source: "ai_user", text: "first" }),
      makeTurn({ seq: 2, source: "ai_assistant", text: "reply" }),
      makeTurn({
        seq: 3,
        source: "ai_tool",
        text: "{}",
        toolCallId: "c1",
      }),
      makeTurn({ seq: 4, source: "ai_user", text: "second" }),
    ];

    const items = threadTurnsToConversationItems(turns);
    expect(items[0]).toMatchObject({ type: "presentation", turnIndex: 0 });
    expect(items[1]).toMatchObject({ type: "user", turnIndex: 1 });
    expect(items[2]).toMatchObject({ type: "assistant", turnIndex: 1 });
    expect(items[3]).toMatchObject({ type: "tool", turnIndex: 1 });
    expect(items[4]).toMatchObject({ type: "user", turnIndex: 2 });
  });

  it("infers interactionType from data shape (button_click / button_continue / form_submitted)", () => {
    const items = threadTurnsToConversationItems([
      makeTurn({
        source: "presentation_user",
        nodeLabel: "Carousel",
        nodeType: "carousel",
        text: "clicked: Buy",
        data: { buttonId: "buy", buttonLabel: "Buy", selectedItem: { id: 1 } },
      }),
      makeTurn({
        source: "presentation_user",
        nodeLabel: "Link",
        nodeType: "template",
        text: "continued: https://example.com",
        data: { buttonId: "go", buttonLabel: "Open", url: "https://example.com" },
      }),
      makeTurn({
        source: "presentation_user",
        nodeLabel: "Form",
        nodeType: "form",
        text: "name=Alice, age=30",
        data: { name: "Alice", age: 30 },
      }),
    ]);

    expect(items[0].presentation?.interactionType).toBe("button_click");
    expect(items[1].presentation?.interactionType).toBe("button_continue");
    expect(items[2].presentation?.interactionType).toBe("form_submitted");
  });

  it("snapshots nodeLabel and data so renderer can compose chip header without parsing text", () => {
    const items = threadTurnsToConversationItems([
      makeTurn({
        source: "presentation_user",
        nodeLabel: "MyTemplate",
        nodeType: "template",
        text: "clicked: AI와 대화하기",
        data: { buttonId: "chat", buttonLabel: "AI와 대화하기" },
      }),
    ]);

    expect(items[0].presentation).toEqual({
      nodeLabel: "MyTemplate",
      nodeType: "template",
      interactionType: "button_click",
      data: { buttonId: "chat", buttonLabel: "AI와 대화하기" },
    });
  });

  it("strips [user-input]…[/user-input] markers from text bodies (§9.5 compat)", () => {
    const items = threadTurnsToConversationItems([
      makeTurn({
        source: "presentation_user",
        text: "clicked: [user-input]AI와 대화하기[/user-input]",
        data: { buttonId: "chat", buttonLabel: "AI와 대화하기" },
      }),
      makeTurn({
        source: "ai_user",
        text: "[user-input]질문[/user-input]",
      }),
    ]);

    expect(items[0].content).toBe("clicked: AI와 대화하기");
    expect(items[1].content).toBe("질문");
  });

  it("carries assistantToolCalls from turn.toolCalls when present", () => {
    const items = threadTurnsToConversationItems([
      makeTurn({
        source: "ai_assistant",
        text: "",
        toolCalls: [
          { id: "c1", name: "get_weather", arguments: '{"city":"Seoul"}' },
        ],
      }),
    ]);

    expect(items[0].assistantToolCalls).toEqual([
      { id: "c1", name: "get_weather", arguments: '{"city":"Seoul"}' },
    ]);
  });

  it("ai_assistant before any ai_user gets turnIndex 1 fallback (edge case)", () => {
    // Transient snapshot mid-execution where only assistant has been pushed
    // — turnIndex must be a stable non-zero so renderer key paths stay valid.
    const items = threadTurnsToConversationItems([
      makeTurn({ source: "ai_assistant", text: "first reply" }),
    ]);
    expect(items[0]).toMatchObject({
      type: "assistant",
      turnIndex: 1,
    });
  });

  it("ai_tool before any ai_user also gets turnIndex 1 fallback", () => {
    const items = threadTurnsToConversationItems([
      makeTurn({
        source: "ai_tool",
        text: "{}",
        toolCallId: "c1",
      }),
    ]);
    expect(items[0]).toMatchObject({ type: "tool", turnIndex: 1 });
  });

  it("presentation_user with undefined data falls back to form_submitted", () => {
    const items = threadTurnsToConversationItems([
      makeTurn({ source: "presentation_user", data: undefined }),
    ]);
    expect(items[0].presentation?.interactionType).toBe("form_submitted");
  });

  it("prefers explicit turn.interactionType over data shape inference", () => {
    // Backend may eventually populate interactionType directly; honour it
    // even when data shape would suggest otherwise.
    const items = threadTurnsToConversationItems([
      makeTurn({
        source: "presentation_user",
        // data has buttonId but no url — would infer button_click
        data: { buttonId: "x", buttonLabel: "X" },
        interactionType: "form_submitted",
      }),
    ]);
    expect(items[0].presentation?.interactionType).toBe("form_submitted");
  });

  it("unknown source values are silently skipped with a console.warn", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const items = threadTurnsToConversationItems([
      // Forward-compat: backend ships a value the frontend doesn't know yet
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      makeTurn({ source: "future_source" as any, text: "x" }),
      makeTurn({ source: "ai_user", text: "real user" }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0].type).toBe("user");
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("unknown ConversationTurnSource"),
      expect.anything(),
    );
    warnSpy.mockRestore();
  });
});

// CLE-EXEC-PREVIEW-STORE 「다른 노드 실행의 항목」
describe("threadTurnsToConversationItems — 다른 노드 실행의 항목", () => {
  const turn = (
    nodeId: string,
    source: ConversationTurn["source"],
    at: string,
  ): ConversationTurn => ({
    seq: 0,
    nodeId,
    nodeLabel: nodeId,
    nodeType: "ai_agent",
    source,
    text: source,
    timestamp: `2026-12-31T00:00:${at}Z`,
  });
  const turns = [
    turn("ai-1", "ai_user", "01.000"),
    turn("ai-1", "ai_assistant", "02.000"),
    turn("form-1", "presentation_user", "03.000"),
    turn("ai-2", "ai_user", "04.000"),
    turn("ai-2", "ai_tool", "04.500"),
    turn("ai-2", "ai_assistant", "05.000"),
  ];
  const marks = (...args: Parameters<typeof threadTurnsToConversationItems>) =>
    threadTurnsToConversationItems(...args).map((item) => item.isFromOtherRow);

  it("대기 노드가 만들지 않은 항목에만 표시한다", () => {
    const items = threadTurnsToConversationItems(turns, {
      nodeId: "ai-2",
      startedAt: "2026-12-31T00:00:03.500Z",
    });
    expect(items.map((item) => item.isFromOtherRow)).toEqual([
      true,
      true,
      true,
      undefined,
      undefined,
      undefined,
    ]);
    for (const item of items.slice(3)) {
      expect(item).not.toHaveProperty("isFromOtherRow");
    }
  });

  it("같은 노드의 항목은 대기 행이 시작하기 전의 것에만 표시한다", () => {
    const startedAt = "2026-12-31T00:00:04.000Z";
    const again = turns.map((t) => ({ ...t, nodeId: "ai-1" }));
    expect(marks(again, { nodeId: "ai-1", startedAt })).toEqual([
      true,
      true,
      true,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it.each([
    ["대기 행의 시작 시각이 없으면", { startedAt: undefined }, {}],
    ["턴의 시각이 없으면", {}, { timestamp: undefined }],
    ["시각을 읽을 수 없으면", {}, { timestamp: "-" }],
    ["턴의 노드를 모르면", {}, { nodeId: "" }],
  ])("%s 같은 노드의 항목으로 본다", (_label, row, patch) => {
    const ownRow = {
      nodeId: "ai-1",
      startedAt: "2026-12-31T00:00:09.000Z",
      ...row,
    };
    expect(marks([{ ...turns[1], ...patch }], ownRow)).toEqual([undefined]);
  });

  it("대기 행을 넘기지 않으면 표시하지 않는다", () => {
    expect(marks(turns).every((mark) => mark === undefined)).toBe(true);
  });
});

describe("mergeOrphanToolItems — 여러 노드 실행의 대화", () => {
  const other = (item: ConversationItem): ConversationItem => ({
    ...item,
    isFromOtherRow: true,
  });
  const callsTool = (turnIndex: number) =>
    assistant({ content: "", turnIndex, assistantToolCalls: [{ name: "t" }] });
  const outline = (items: ConversationItem[]) =>
    items.map(
      (i) =>
        `${i.isFromOtherRow ? "other " : ""}${i.toolCallId ?? (i.content || "calls")}:${i.turnIndex}`,
    );
  const before = [
    other(user("A1?", 1)),
    other(assistant({ content: "A1", turnIndex: 1 })),
    other(user("A2?", 2)),
    other(assistant({ content: "A2", turnIndex: 2 })),
  ];

  it("노드 실행의 번호를 실행 전체의 번호로 옮겨 자기 턴에 넣는다", () => {
    const merged = mergeOrphanToolItems(
      [...before, user("B1?", 3), assistant({ content: "B1", turnIndex: 3 })],
      [
        user("B1?", 1),
        callsTool(1),
        tool("c1", { turnIndex: 1 }),
        assistant({ content: "B1", turnIndex: 1 }),
      ],
    );
    expect(outline(merged)).toEqual([
      ...outline(before),
      "B1?:3",
      "calls:3",
      "c1:3",
      "B1:3",
    ]);
  });

  it("앞 노드의 답과 턴 번호를 나눠 쓰면 자기 답 앞에 넣는다", () => {
    const merged = mergeOrphanToolItems(
      [...before, assistant({ content: "B1", turnIndex: 2 })],
      [
        user("A2?", 1),
        tool("c1", { turnIndex: 1 }),
        assistant({ content: "B1", turnIndex: 1 }),
      ],
    );
    expect(outline(merged)).toEqual([...outline(before), "c1:2", "B1:2"]);
  });

  it("답이 없는 턴의 도구 행은 그 턴의 끝에 넣는다", () => {
    const answer = assistant({ content: "A2", turnIndex: 2 });
    const merged = mergeOrphanToolItems(
      [user("A1?", 1), user("A2?", 2), answer],
      [user("A1?", 1), callsTool(1), user("A2?", 2), answer],
    );
    expect(outline(merged)).toEqual(["A1?:1", "calls:1", "A2?:2", "A2:2"]);
  });

  it("앞 노드의 도구 호출이 같은 번호로 있어도 자기 도구 호출을 옮긴다", () => {
    // 앞 노드만 `includeToolTurns` 를 켰다.
    const merged = mergeOrphanToolItems(
      [
        ...before.slice(0, 3),
        other(callsTool(2)),
        before[3],
        assistant({ content: "B1", turnIndex: 2 }),
      ],
      [callsTool(1), assistant({ content: "B1", turnIndex: 1 })],
    );
    expect(outline(merged).slice(2)).toEqual([
      "other A2?:2",
      "other calls:2",
      "other A2:2",
      "calls:2",
      "B1:2",
    ]);
  });

  it("번호를 나눠 쓴 턴에 글이 같은 답이 없어도 앞 노드의 답 앞에는 넣지 않는다", () => {
    const merged = mergeOrphanToolItems(
      [...before, assistant({ content: "B1", turnIndex: 2 })],
      [tool("c1", { turnIndex: 1 }), assistant({ content: "가린 글", turnIndex: 1 })],
    );
    expect(outline(merged)).toEqual([...outline(before), "c1:2", "B1:2"]);
  });

  it("스레드에 답이 하나 더 있어도 `prev` 의 마지막 답을 찾아 번호를 맞춘다", () => {
    const merged = mergeOrphanToolItems(
      [
        ...before,
        user("B1?", 3),
        assistant({ content: "B1", turnIndex: 3 }),
        user("B2?", 4),
        assistant({ content: "B2", turnIndex: 4 }),
      ],
      [
        user("B1?", 1),
        tool("c1", { turnIndex: 1 }),
        assistant({ content: "B1", turnIndex: 1 }),
      ],
    );
    expect(outline(merged).slice(4)).toEqual([
      "B1?:3",
      "c1:3",
      "B1:3",
      "B2?:4",
      "B2:4",
    ]);
  });

  it("글이 같은 답이 없으면 마지막 답끼리 맞춘다", () => {
    const merged = mergeOrphanToolItems(
      [...before, user("B1?", 3), assistant({ content: "B1", turnIndex: 3 })],
      [tool("c1", { turnIndex: 1 }), assistant({ content: "가린 글", turnIndex: 1 })],
    );
    expect(outline(merged).slice(4)).toEqual(["B1?:3", "c1:3", "B1:3"]);
  });

  it("다른 노드 실행의 대화에서 가져온 항목에 표시한다", () => {
    // 두 노드의 답이 같은 글이어도 앞 노드의 답끼리 맞춘다.
    const same = [
      other(user("A1?", 1)),
      other(assistant({ content: "네", turnIndex: 1 })),
      user("B1?", 2),
      assistant({ content: "네", turnIndex: 2 }),
    ];
    const merged = mergeOrphanToolItems(
      same,
      [
        user("A1?", 1),
        tool("c1", { turnIndex: 1 }),
        assistant({ content: "네", turnIndex: 1 }),
      ],
      { prevIsOtherRow: true },
    );
    expect(outline(merged)).toEqual([
      "other A1?:1",
      "other c1:1",
      "other 네:1",
      "B1?:2",
      "네:2",
    ]);
  });

  it("앞선 두 노드가 번호를 나눠 썼으면 그 도구를 부른 답 앞에 넣는다", () => {
    const second = other(assistant({ content: "B1", turnIndex: 2 }));
    const merged = mergeOrphanToolItems(
      [...before, second, user("C1?", 3)],
      [...before, other(tool("c1", { turnIndex: 2 })), second],
      { prevIsOtherRow: true },
    );
    expect(outline(merged)).toEqual([
      ...outline(before),
      "other c1:2",
      "other B1:2",
      "C1?:3",
    ]);
  });
});

// PR follow-up: includeToolTurns:false thread snapshot 적용 시 live tool 아이템이
// 사라지는 회귀 (PR #206 후속) 차단. merge 헬퍼는 spec §1.1 의 의도된 lean
// thread 와 UI transparency 요구 사이의 다리 역할을 한다.
describe("mergeOrphanToolItems", () => {
  it("includeToolTurns:false 시 누락된 tool 아이템을 final assistant 직전으로 끼워넣는다", () => {
    const threadItems: ConversationItem[] = [
      user("질문"),
      assistant({ content: "최종 답변" }),
    ];
    const prev: ConversationItem[] = [
      user("질문"),
      assistant({
        content: "",
        assistantToolCalls: [{ name: "kb_search", arguments: "{}" }],
      }),
      tool("call_1"),
      assistant({ content: "최종 답변" }),
    ];
    const merged = mergeOrphanToolItems(threadItems, prev);
    // intermediate assistant + tool 모두 보존돼야 한다.
    expect(merged.map((i) => i.type)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    // tool 아이템은 final assistant 바로 앞.
    expect(merged[2].type).toBe("tool");
    expect((merged[2] as ConversationItem).toolCallId).toBe("call_1");
    // intermediate assistant 는 user 바로 뒤.
    expect((merged[1] as ConversationItem).assistantToolCalls).toEqual([
      { name: "kb_search", arguments: "{}" },
    ]);
  });

  it("thread 가 이미 같은 toolCallId 를 들고 있으면 (includeToolTurns:true) no-op", () => {
    const threadItems: ConversationItem[] = [
      user("질문"),
      assistant({
        content: "",
        assistantToolCalls: [{ name: "kb_search", arguments: "{}" }],
      }),
      tool("call_1"),
      assistant({ content: "최종" }),
    ];
    const prev: ConversationItem[] = [...threadItems];
    const merged = mergeOrphanToolItems(threadItems, prev);
    expect(merged).toHaveLength(threadItems.length);
    expect(merged).toEqual(threadItems);
  });

  it("multi-turn: 각 turn 의 tool 은 그 turn 의 final assistant 직전에 배치된다", () => {
    const threadItems: ConversationItem[] = [
      user("Q1", 1),
      assistant({ content: "A1", turnIndex: 1 }),
      user("Q2", 2),
      assistant({ content: "A2", turnIndex: 2 }),
    ];
    const prev: ConversationItem[] = [
      user("Q1", 1),
      tool("c1", { turnIndex: 1 }),
      assistant({ content: "A1", turnIndex: 1 }),
      user("Q2", 2),
      tool("c2", { turnIndex: 2 }),
      assistant({ content: "A2", turnIndex: 2 }),
    ];
    const merged = mergeOrphanToolItems(threadItems, prev);
    expect(merged.map((i) => `${i.type}:${i.turnIndex}`)).toEqual([
      "user:1",
      "tool:1",
      "assistant:1",
      "user:2",
      "tool:2",
      "assistant:2",
    ]);
  });

  it("같은 turn 에 tool 이 여러 개면 prev 의 상대 순서를 유지해 final assistant 직전에 일괄 삽입", () => {
    const threadItems: ConversationItem[] = [
      user("질문"),
      assistant({ content: "최종" }),
    ];
    const prev: ConversationItem[] = [
      user("질문"),
      tool("call_A"),
      tool("call_B"),
      assistant({ content: "최종" }),
    ];
    const merged = mergeOrphanToolItems(threadItems, prev);
    expect(
      merged.map((i) => (i.type === "tool" ? `tool:${i.toolCallId}` : i.type)),
    ).toEqual(["user", "tool:call_A", "tool:call_B", "assistant"]);
  });

  it("prev 가 비어있으면 thread 를 그대로 반환", () => {
    const threadItems: ConversationItem[] = [
      user("질문"),
      assistant({ content: "답변" }),
    ];
    expect(mergeOrphanToolItems(threadItems, [])).toEqual(threadItems);
  });

  it("content 가 있는 intermediate assistant (LLM 이 thinking 텍스트 emit) 는 보수적으로 orphan 에 포함하지 않는다", () => {
    const threadItems: ConversationItem[] = [
      user("질문"),
      assistant({ content: "최종" }),
    ];
    const prev: ConversationItem[] = [
      user("질문"),
      assistant({
        content: "Let me check the products.",
        assistantToolCalls: [{ name: "kb", arguments: "{}" }],
      }),
      tool("call_1"),
      assistant({ content: "최종" }),
    ];
    // content 있는 assistant 는 보존되지 않고 (heuristic 한계), tool 만 보존.
    const merged = mergeOrphanToolItems(threadItems, prev);
    expect(merged.map((i) => i.type)).toEqual(["user", "tool", "assistant"]);
  });

  it("whitespace-only content + toolCalls 인 intermediate assistant 는 orphan 으로 보존 (PR #206 회귀 케이스)", () => {
    const threadItems: ConversationItem[] = [
      user("질문"),
      assistant({ content: "최종" }),
    ];
    const prev: ConversationItem[] = [
      user("질문"),
      assistant({
        content: " \n ",
        assistantToolCalls: [{ name: "kb", arguments: "{}" }],
      }),
      tool("call_1"),
      assistant({ content: "최종" }),
    ];
    const merged = mergeOrphanToolItems(threadItems, prev);
    expect(merged.map((i) => i.type)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
  });
});

// spec §9.6 + §9.9 Inv-5 — 단일 결정 함수 회귀 테스트. SummaryView 와 좌측
// ResultTimeline 양 surface 가 동일 결과를 사용해야 함을 보장.
describe("groupToolCallItems (§9.6 단일 결정 함수, Inv-5)", () => {
  it("blank intermediate assistant + 후행 1 tool → parent 1개 + child 1개", () => {
    const items: ConversationItem[] = [
      assistant({
        content: " \n ",
        assistantToolCalls: [{ name: "kb_search", arguments: "{}" }],
      }),
      tool("c1"),
    ];
    const { claimedToolIndices, childrenByParent } = groupToolCallItems(items);
    expect(Array.from(claimedToolIndices)).toEqual([1]);
    expect(childrenByParent.get(0)).toEqual([1]);
    expect(childrenByParent.size).toBe(1);
  });

  it("intermediate 2개 + tool 3개 (사용자 보고 시나리오) — 각 parent 가 자기 toolCalls.length 만큼 sequence-claim", () => {
    const items: ConversationItem[] = [
      user("질문"),
      assistant({
        content: "",
        assistantToolCalls: [
          { name: "tA", arguments: "{}" },
          { name: "tB", arguments: "{}" },
        ],
      }),
      assistant({
        content: "",
        assistantToolCalls: [{ name: "tC", arguments: "{}" }],
      }),
      tool("c1"),
      tool("c2"),
      tool("c3"),
      assistant({ content: "최종" }),
    ];
    const { claimedToolIndices, childrenByParent } = groupToolCallItems(items);
    // tool 인덱스 3,4 → parent 1 의 child / tool 인덱스 5 → parent 2 의 child.
    expect(childrenByParent.get(1)).toEqual([3, 4]);
    expect(childrenByParent.get(2)).toEqual([5]);
    expect(Array.from(claimedToolIndices).sort()).toEqual([3, 4, 5]);
    // final assistant 는 parent 아님.
    expect(childrenByParent.has(6)).toBe(false);
  });

  it("결과가 기록되지 않은 render_* 호출이 다음 라운드의 도구를 가져가지 않는다", () => {
    const at = "2027-01-01T00:00:00.000Z";
    const node = { nodeId: "n", nodeLabel: "AI", nodeType: "ai_agent" };
    const thread = [
      { source: "ai_user", text: "질문" },
      {
        source: "ai_assistant",
        text: "",
        toolCalls: [
          { id: "r1", name: "render_table", arguments: "{}" },
          { id: "k1", name: "kb_search", arguments: "{}" },
        ],
      },
      { source: "ai_tool", text: "{}", toolCallId: "k1" },
      {
        source: "ai_assistant",
        text: "",
        toolCalls: [{ id: "k2", name: "kb_search", arguments: "{}" }],
      },
      { source: "ai_tool", text: "{}", toolCallId: "k2" },
      { source: "ai_assistant", text: "최종" },
    ].map((turn, seq) => ({
      ...node,
      ...turn,
      seq,
      timestamp: at,
    })) as ConversationTurn[];

    const items = threadTurnsToConversationItems(thread);
    const reloaded = groupToolCallItems(items);
    expect(reloaded.childrenByParent.get(1)).toEqual([2]);
    expect(reloaded.childrenByParent.get(3)).toEqual([4]);

    // 실행 중에 받은 render_* 행은 thread 에 없어도 남고 자기를 부른 메시지에 묶인다.
    const live = mergeOrphanToolItems(items, [
      { type: "tool", content: "", turnIndex: 1, toolCallId: "r1" },
    ]);
    const rendered = live.findIndex((it) => it.toolCallId === "r1");
    expect(rendered).toBeGreaterThan(-1);
    expect(groupToolCallItems(live).childrenByParent.get(1)).toEqual([
      2,
      rendered,
    ]);
  });

  describe("호출 id 가 고르지 않은 기록", () => {
    const calls = (...ids: (string | undefined)[]) =>
      assistant({
        content: "",
        assistantToolCalls: ids.map((id) => ({
          ...(id ? { id } : {}),
          name: "kb_search",
          arguments: "{}",
        })),
      });
    const children = (items: ConversationItem[]) =>
      Object.fromEntries(groupToolCallItems(items).childrenByParent);

    it("id 가 없는 옛 기록 뒤에 id 가 있는 기록이 이어지면 각자 자기 도구를 묶는다", () => {
      expect(
        children([calls(undefined), tool("k1"), calls("k2"), tool("k2")]),
      ).toEqual({ 0: [1], 2: [3] });
    });

    it("결과가 없는 옛 기록의 호출은 뒤 기록이 id 로 부른 도구를 가져가지 않는다", () => {
      expect(children([calls(undefined), calls("k2"), tool("k2")])).toEqual({
        0: [],
        1: [2],
      });
    });

    it("한 메시지 안에 id 가 있는 호출과 없는 호출이 섞이면 호출 수만큼 묶는다", () => {
      expect(
        children([calls("k1", undefined), tool("k1"), tool("old"), tool("x")]),
      ).toEqual({ 0: [1, 2] });
    });

    it("라운드마다 같은 id 를 다시 써도 가까운 쪽이 묶는다", () => {
      expect(
        children([calls("same"), tool("same"), calls("same"), tool("same")]),
      ).toEqual({ 0: [1], 2: [3] });
      // 앞 호출의 결과가 기록에 없어도 뒤 라운드의 결과를 가져가지 않는다.
      expect(children([calls("same"), calls("same"), tool("same")])).toEqual({
        0: [],
        1: [2],
      });
    });

    it("한 메시지의 두 호출이 같은 id 여도 결과 둘을 모두 묶는다", () => {
      expect(
        children([calls("same", "same"), tool("same"), tool("same")]),
      ).toEqual({ 0: [1, 2] });
    });
  });

  it("content 가 blank 가 아닌 intermediate 는 parent 아님 (heuristic 한계)", () => {
    const items: ConversationItem[] = [
      assistant({
        content: "Let me check",
        assistantToolCalls: [{ name: "kb", arguments: "{}" }],
      }),
      tool("c1"),
    ];
    const { claimedToolIndices, childrenByParent } = groupToolCallItems(items);
    expect(claimedToolIndices.size).toBe(0);
    expect(childrenByParent.size).toBe(0);
  });

  it("CT-S8 — 양 surface 가 같은 items 에서 동일 결과 (Inv-5)", () => {
    const items: ConversationItem[] = [
      user("질문"),
      assistant({
        content: "",
        assistantToolCalls: [{ name: "kb", arguments: "{}" }],
      }),
      tool("c1"),
      assistant({ content: "답변" }),
    ];
    // 두 surface 가 같은 입력을 두 번 호출해도 동일 결과 (deterministic).
    const a = groupToolCallItems(items);
    const b = groupToolCallItems(items);
    expect(Array.from(a.claimedToolIndices)).toEqual(
      Array.from(b.claimedToolIndices),
    );
    expect(Array.from(a.childrenByParent.entries())).toEqual(
      Array.from(b.childrenByParent.entries()),
    );
  });

  it("tool 가 부족하면 가능한 만큼만 claim", () => {
    const items: ConversationItem[] = [
      assistant({
        content: "",
        assistantToolCalls: [
          { name: "tA", arguments: "{}" },
          { name: "tB", arguments: "{}" },
        ],
      }),
      tool("c1"),
      // tB 짝이 되는 tool 미도착.
    ];
    const { childrenByParent } = groupToolCallItems(items);
    // toolCalls.length=2 인데 tool 1개만 있어도 그만큼만 claim.
    expect(childrenByParent.get(0)).toEqual([1]);
  });
});

describe("inferInteractionTypeFromData (§9.1 data shape rules)", () => {
  it("button_click when data has buttonId but no url", () => {
    expect(
      inferInteractionTypeFromData({ buttonId: "x", buttonLabel: "X" }),
    ).toBe("button_click");
  });

  it("button_continue requires BOTH buttonId AND url (stray url in form payload doesn't mis-classify)", () => {
    expect(
      inferInteractionTypeFromData({ buttonId: "x", buttonLabel: "X", url: "u" }),
    ).toBe("button_continue");
    // url alone without buttonId is treated as form_submitted (a form may
    // legitimately submit a 'url' field).
    expect(
      inferInteractionTypeFromData({ url: "https://example.com" }),
    ).toBe("form_submitted");
  });

  it("form_submitted for plain field maps and missing data", () => {
    expect(inferInteractionTypeFromData({ name: "A", age: 3 })).toBe(
      "form_submitted",
    );
    expect(inferInteractionTypeFromData(undefined)).toBe("form_submitted");
  });
});

// spec/conventions/conversation-thread.md §1.1 + §9.1 + §9.10 CT-S9
describe("system_error source — threadTurnsToConversationItems + parseHistoryMessages", () => {
  it("threadTurnsToConversationItems maps system_error turn to ConversationItem with structured systemError payload", () => {
    const turns = [
      {
        seq: 0,
        nodeId: "agent-1",
        nodeLabel: "CS Bot",
        nodeType: "ai_agent",
        source: "ai_user" as const,
        text: "주문 확인",
      },
      {
        seq: 1,
        nodeId: "agent-1",
        nodeLabel: "CS Bot",
        nodeType: "ai_agent",
        source: "system_error" as const,
        text: "Anthropic 429",
        data: {
          code: "LLM_RATE_LIMIT",
          message: "Anthropic 429",
          retryable: true,
          retryAfterSec: 30,
          nodeId: "agent-1",
          nodeLabel: "CS Bot",
        },
      },
    ];
    const items = threadTurnsToConversationItems(turns);
    expect(items).toHaveLength(2);
    expect(items[1].type).toBe("system_error");
    expect(items[1].systemError).toMatchObject({
      code: "LLM_RATE_LIMIT",
      retryable: true,
      retryAfterSec: 30,
      nodeId: "agent-1",
      nodeLabel: "CS Bot",
    });
  });

  it("threadTurnsToConversationItems falls back on missing data fields gracefully", () => {
    const turns = [
      {
        seq: 0,
        nodeId: "agent-1",
        nodeLabel: "CS Bot",
        nodeType: "ai_agent",
        source: "system_error" as const,
        text: "fallback message",
        // data 누락 — fallback shape
      },
    ];
    const items = threadTurnsToConversationItems(turns);
    expect(items[0].type).toBe("system_error");
    expect(items[0].systemError).toMatchObject({
      code: "UNKNOWN_ERROR",
      message: "fallback message",
      retryable: false,
      nodeId: "agent-1",
      nodeLabel: "CS Bot",
    });
  });

  // CT-S9 (history view branch — OQ3 decision)
  it("parseHistoryMessages synthesizes system_error at the end when output.error is set", () => {
    const outputData = {
      config: {},
      output: {
        result: {
          messages: [
            { role: "user", content: "환불" },
            { role: "assistant", content: "" },
          ],
          turnCount: 1,
        },
        error: {
          code: "LLM_RATE_LIMIT",
          message: "Rate limited (after 1 turn)",
          details: { retryable: true, retryAfterSec: 60 },
        },
      },
      meta: { interactionType: "ai_conversation" },
    };
    const items = parseHistoryMessages(outputData);
    expect(items.length).toBeGreaterThan(0);
    const last = items[items.length - 1];
    expect(last.type).toBe("system_error");
    expect(last.systemError?.code).toBe("LLM_RATE_LIMIT");
    expect(last.systemError?.retryable).toBe(true);
    expect(last.systemError?.retryAfterSec).toBe(60);
  });

  // CT-S10 — non-retryable, no retry signal
  it("parseHistoryMessages synthesizes system_error with retryable=false when details.retryable is false", () => {
    const outputData = {
      config: {},
      output: {
        result: { messages: [{ role: "user", content: "x" }], turnCount: 1 },
        error: {
          code: "LLM_CALL_FAILED",
          message: "401 unauthorized",
          details: { retryable: false },
        },
      },
    };
    const items = parseHistoryMessages(outputData);
    const last = items[items.length - 1];
    expect(last.type).toBe("system_error");
    expect(last.systemError?.retryable).toBe(false);
    expect(last.systemError?.retryAfterSec).toBeUndefined();
  });

  it("parseHistoryMessages does NOT synthesize system_error when output.error is absent", () => {
    const outputData = {
      config: {},
      output: {
        result: { messages: [{ role: "user", content: "x" }], turnCount: 1 },
      },
    };
    const items = parseHistoryMessages(outputData);
    expect(items.every((i) => i.type !== "system_error")).toBe(true);
  });

  // §9.6 (Inv-5 보조): system_error 는 tool-call group 분류 대상 외
  it("groupToolCallItems does not absorb system_error into parent/child grouping", () => {
    const items: ConversationItem[] = [
      user("question"),
      assistant({
        content: "",
        assistantToolCalls: [{ name: "kb_search", arguments: "{}" }],
      }),
      tool("c1"),
      // system_error 는 후행 위치 — parent 의 child 로 흡수되지 않음
      {
        type: "system_error",
        content: "error",
        turnIndex: 0,
        systemError: {
          code: "LLM_RATE_LIMIT",
          message: "error",
          retryable: true,
          nodeId: "n",
          nodeLabel: "L",
        },
      },
    ];
    const { claimedToolIndices, childrenByParent } = groupToolCallItems(items);
    // index 2 (tool) 만 claim, index 3 (system_error) 은 unclaim
    expect(Array.from(claimedToolIndices)).toEqual([2]);
    // system_error index 가 childrenByParent 의 어느 array 에도 등장하지 않음
    for (const [, children] of childrenByParent) {
      expect(children.includes(3)).toBe(false);
    }
  });
});

// [대화 미리보기](CLE-EXEC-PREVIEW) 「회귀 차단 시나리오」 CT-S18 / CT-S19 / CT-S20
// — 그 턴에 KB 도구(`kb_*`) 호출이 가져온 청크를 턴 단위로 모아 🔎 `rag` 행으로 표시.
// 같은 호출의 🔧 `tool` 행과 보여 주는 단위가 달라 별도 행으로 구분한다 (「세 가지 구분 신호」).
describe("mergeRagRetrievalItems (CT-S18/S19/S20)", () => {
  // 실제 지식 저장소 도구 이름 형식 `kb_<KB id>` (백엔드 `kbToolName`).
  // src/lib 는 @/components 를 import 할 수 없어(레이어 가드) fixture 의 CT_S18_KB_TOOL 과 같은 값을 따로 둔다.
  const KB_TOOL = "kb_0b6c2e1a_6d1f_4c1e_9a63_2f3d4e5f6a7b";
  const src = (name: string) => ({
    chunkId: `c-${name}`,
    documentId: `d-${name}`,
    documentName: name,
    content: "…",
    score: 0.9,
  });

  it("CT-S18: KB 청크 행과 같은 턴의 도구 호출 행이 각각 독립 행으로 남는다", () => {
    const items: ConversationItem[] = [
      { type: "user", content: "환불 규정?", turnIndex: 1 },
      {
        type: "assistant",
        content: "",
        turnIndex: 1,
        assistantToolCalls: [{ name: KB_TOOL, arguments: "{}" }],
      },
      { type: "tool", content: "[]", turnIndex: 1 },
      { type: "assistant", content: "환불은 7일 이내입니다", turnIndex: 1 },
    ];
    const out = mergeRagRetrievalItems(items, [
      { turnIndex: 1, ragSources: [src("환불.md"), src("약관.md")], ragDiagnostics: null },
    ]);

    expect(out.map((i) => i.type)).toEqual([
      "user",
      "rag",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(out.filter((i) => i.type === "tool")).toHaveLength(1);
    const rag = out.find((i) => i.type === "rag")!;
    expect(rag.turnIndex).toBe(1);
    expect(rag.rag?.sources.map((s) => s.documentName)).toEqual([
      "환불.md",
      "약관.md",
    ]);
  });

  it("CT-S19: turnDebug 가 없거나 결과 0건이면 행을 만들지 않는다", () => {
    const items: ConversationItem[] = [
      { type: "user", content: "안녕", turnIndex: 1 },
      { type: "assistant", content: "네", turnIndex: 1 },
    ];
    expect(mergeRagRetrievalItems(items, [])).toEqual(items);
    expect(
      mergeRagRetrievalItems(items, [
        { turnIndex: 1, ragSources: [], ragDiagnostics: null },
      ]),
    ).toEqual(items);
  });

  it("CT-S20: 해당 turnIndex 에 assistant 가 없으면 행을 붙이지 않는다 (cross-node 스코프)", () => {
    const items: ConversationItem[] = [
      { type: "presentation", content: "버튼 클릭", turnIndex: 1 },
      { type: "user", content: "질문", turnIndex: 2 },
      { type: "assistant", content: "답변", turnIndex: 2 },
    ];
    const out = mergeRagRetrievalItems(items, [
      { turnIndex: 1, ragSources: [src("무관.md")], ragDiagnostics: null },
      { turnIndex: 2, ragSources: [src("관련.md")], ragDiagnostics: null },
    ]);
    expect(out.map((i) => i.type)).toEqual([
      "presentation",
      "user",
      "rag",
      "assistant",
    ]);
    expect(out.find((i) => i.type === "rag")!.turnIndex).toBe(2);
  });

  it.each([
    ["다른 노드 실행의 답", { isFromOtherRow: true as const }],
    ["앞 노드에서 주입한 답", { isInjected: true }],
  ])("CT-S20: 턴 번호가 같아도 %s에는 붙이지 않는다", (_label, mark) => {
    const items: ConversationItem[] = [
      { type: "user", content: "질문", turnIndex: 1 },
      { type: "assistant", content: "앞 노드의 답", turnIndex: 1, ...mark },
      { type: "assistant", content: "이 노드의 답", turnIndex: 1 },
    ];
    const out = mergeRagRetrievalItems(items, [
      { turnIndex: 1, ragSources: [src("a.md")], ragDiagnostics: null },
    ]);
    expect(out.map((i) => i.type)).toEqual([
      "user",
      "assistant",
      "rag",
      "assistant",
    ]);
    expect(out[1].metadata?.ragChunks).toBeUndefined();
    expect(out[3].metadata?.ragChunks).toBe(1);
  });

  it("같은 턴에 assistant 가 여러 개여도 행은 첫 assistant 앞 1개만", () => {
    const items: ConversationItem[] = [
      { type: "user", content: "q", turnIndex: 1 },
      { type: "assistant", content: "", turnIndex: 1, assistantToolCalls: [{ name: "t" }] },
      { type: "assistant", content: "final", turnIndex: 1 },
    ];
    const out = mergeRagRetrievalItems(items, [
      { turnIndex: 1, ragSources: [src("a.md")], ragDiagnostics: null },
    ]);
    expect(out.filter((i) => i.type === "rag")).toHaveLength(1);
    expect(out.map((i) => i.type)).toEqual(["user", "rag", "assistant", "assistant"]);
  });

  // [실행 결과 드로어](CLE-EXEC-RUN-DRAWER) 「AI 응답」 행의 `📚 N`. 🔎 행 · 📚 칩과
  // 같은 `ragSources` 로 센다(Inv-9).
  it("그 턴 assistant 항목의 metadata.ragChunks 를 그 턴 청크 수로 채운다", () => {
    const items: ConversationItem[] = [
      { type: "user", content: "q", turnIndex: 1 },
      {
        type: "assistant",
        content: "",
        turnIndex: 1,
        assistantToolCalls: [{ name: KB_TOOL }],
        metadata: { model: "m", inputTokens: 10 },
      },
      { type: "tool", content: "[]", turnIndex: 1 },
      { type: "assistant", content: "final", turnIndex: 1 },
      { type: "user", content: "q2", turnIndex: 2 },
      { type: "assistant", content: "a2", turnIndex: 2, metadata: { model: "m" } },
    ];
    const out = mergeRagRetrievalItems(items, [
      { turnIndex: 1, ragSources: [src("a.md"), src("b.md"), src("c.md")], ragDiagnostics: null },
    ]);
    const assistants = out.filter((i) => i.type === "assistant");
    expect(assistants.map((i) => i.metadata?.ragChunks)).toEqual([3, 3, undefined]);
    // 기존 metadata 는 보존한다.
    expect(assistants[0].metadata).toEqual({ model: "m", inputTokens: 10, ragChunks: 3 });
    // 도구 · 사용자 항목에는 붙이지 않는다.
    expect(out.find((i) => i.type === "tool")!.metadata).toBeUndefined();
    // 입력 배열의 항목은 바꾸지 않는다.
    expect(items[1].metadata).toEqual({ model: "m", inputTokens: 10 });
    expect(items[3].metadata).toBeUndefined();
  });
});
