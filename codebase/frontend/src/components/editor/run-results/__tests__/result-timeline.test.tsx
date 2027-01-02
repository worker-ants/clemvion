import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

vi.mock("@/lib/node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return {
    getNodeDefinition: (type: string) => NODE_CAPABILITIES[type],
    getCategoryColor: () => "#6B7280",
  };
});

import { ResultTimeline } from "../result-timeline";
import type {
  ConversationItem,
  NodeResult,
} from "@/lib/stores/execution-store";
import {
  messagesToConversationItems,
  threadTurnsToConversationItems,
} from "@/lib/conversation/conversation-utils";
import {
  CT_S18_KB_TOOL,
  ctS18RagAndToolSameTurn,
  ctS19NoTurnDebug,
} from "./fixtures/conversation-scenarios";

function makeResult(overrides: Partial<NodeResult> = {}): NodeResult {
  return {
    nodeId: "n1",
    nodeLabel: "Node 1",
    nodeType: "http_request",
    nodeCategory: "integration",
    status: "completed",
    duration: 142,
    outputData: null,
    ...overrides,
  };
}

describe("ResultTimeline", () => {
  it("renders all results in the list", () => {
    const results = [
      makeResult({ nodeId: "n1", nodeLabel: "Trigger", nodeCategory: "trigger", status: "completed" }),
      makeResult({ nodeId: "n2", nodeLabel: "HTTP Request", nodeCategory: "integration", status: "completed" }),
      makeResult({ nodeId: "n3", nodeLabel: "Table", nodeCategory: "presentation", status: "completed" }),
    ];

    render(
      <ResultTimeline results={results} selectedId={null} onSelect={vi.fn()} conversationMessages={[]} selectedConversationItemIndex={null} onSelectConversationItem={vi.fn()} isLiveConversation={false} />,
    );

    expect(screen.getByText("Trigger")).toBeDefined();
    expect(screen.getByText("HTTP Request")).toBeDefined();
    expect(screen.getByText("Table")).toBeDefined();
  });

  it("highlights the selected item", () => {
    const results = [
      makeResult({ nodeId: "n1", nodeLabel: "Node A" }),
      makeResult({ nodeId: "n2", nodeLabel: "Node B" }),
    ];

    const { container } = render(
      <ResultTimeline results={results} selectedId="n1" onSelect={vi.fn()} conversationMessages={[]} selectedConversationItemIndex={null} onSelectConversationItem={vi.fn()} isLiveConversation={false} />,
    );

    const buttons = container.querySelectorAll("button");
    expect(buttons[0].className).toContain("bg-[hsl(var(--accent))]");
    expect(buttons[1].className).not.toContain("bg-[hsl(var(--accent))]");
  });

  it("calls onSelect when clicking an item", () => {
    const onSelect = vi.fn();
    const results = [makeResult({ nodeId: "n1", nodeLabel: "Click Me" })];

    render(
      <ResultTimeline results={results} selectedId={null} onSelect={onSelect} conversationMessages={[]} selectedConversationItemIndex={null} onSelectConversationItem={vi.fn()} isLiveConversation={false} />,
    );

    fireEvent.click(screen.getByText("Click Me"));
    expect(onSelect).toHaveBeenCalledWith("n1");
  });

  it("displays duration badge", () => {
    const results = [makeResult({ duration: 142 })];

    render(
      <ResultTimeline results={results} selectedId={null} onSelect={vi.fn()} conversationMessages={[]} selectedConversationItemIndex={null} onSelectConversationItem={vi.fn()} isLiveConversation={false} />,
    );

    expect(screen.getByText("142ms")).toBeDefined();
  });

  it("displays seconds for long durations", () => {
    const results = [makeResult({ duration: 2500 })];

    render(
      <ResultTimeline results={results} selectedId={null} onSelect={vi.fn()} conversationMessages={[]} selectedConversationItemIndex={null} onSelectConversationItem={vi.fn()} isLiveConversation={false} />,
    );

    expect(screen.getByText("2.5s")).toBeDefined();
  });

  // CLE-EXEC-RUN-DRAWER 「SOP 에이전트 노드」 — 저장 출력이 비어 있는 첫 대기에서도 대화 행으로 펼친다.
  it("SOP 에이전트 노드는 출력이 비어 있어도 대화 행으로 보인다", () => {
    const results = [
      makeResult({
        nodeId: "sop-1",
        nodeLabel: "SOP Agent",
        nodeType: "sop_agent",
        nodeCategory: "ai",
        status: "waiting_for_input",
        outputData: null,
      }),
    ];

    render(
      <ResultTimeline
        results={results}
        selectedId="sop-1"
        onSelect={vi.fn()}
        conversationMessages={[]}
        selectedConversationItemIndex={null}
        onSelectConversationItem={vi.fn()}
        isLiveConversation
      />,
    );

    expect(screen.getByText("🤖")).toBeDefined();
  });

  it("shows expandable conversation for multi-turn information extractor", () => {
    const results = [
      makeResult({
        nodeId: "n1",
        nodeLabel: "Extractor",
        nodeType: "information_extractor",
        nodeCategory: "ai",
        status: "completed",
        outputData: {
          config: { schema: {}, mode: "multi_turn" },
          output: {
            extracted: { name: "Alice" },
            messages: [
              { role: "user", content: "My name is Alice" },
              { role: "assistant", content: "Got it." },
            ],
            endReason: "completed",
            turnCount: 1,
          },
          meta: { interactionType: "ai_conversation" },
        },
      }),
    ];

    render(
      <ResultTimeline
        results={results}
        selectedId="n1"
        onSelect={vi.fn()}
        conversationMessages={[]}
        selectedConversationItemIndex={null}
        onSelectConversationItem={vi.fn()}
        isLiveConversation={false}
      />,
    );

    expect(screen.getByText("Extractor")).toBeDefined();
    // Multi-turn nodes show robot emoji indicator
    expect(screen.getByText("🤖")).toBeDefined();
    // Click to expand and verify conversation items appear
    fireEvent.click(screen.getByText("Extractor"));
    expect(screen.getByText("My name is Alice")).toBeDefined();
    expect(screen.getByText("Got it.")).toBeDefined();
  });

  // C-18 regression guard: structured envelope keeps `turnCount` in
  // `output.result.*` and `maxTurns` in top-level `config.*` (handler never
  // echoes `output.conversationConfig`). The denominator must be read from
  // `config.maxTurns`, otherwise it falls back to 0 and "/M" is hidden.
  it("reads Turn denominator from config.maxTurns in structured envelope", () => {
    const results = [
      makeResult({
        nodeId: "n1",
        nodeLabel: "Agent",
        nodeType: "ai_agent",
        nodeCategory: "ai",
        status: "completed",
        outputData: {
          config: { mode: "multi_turn", maxTurns: 5 },
          output: {
            result: {
              turnCount: 3,
              endReason: "completed",
              messages: [{ role: "user", content: "hi" }],
            },
          },
          meta: { interactionType: "ai_conversation" },
        },
      }),
    ];

    const { container } = render(
      <ResultTimeline
        results={results}
        selectedId="n1"
        onSelect={vi.fn()}
        conversationMessages={[]}
        selectedConversationItemIndex={null}
        onSelectConversationItem={vi.fn()}
        isLiveConversation={false}
      />,
    );

    expect(container.textContent).toContain("Turn 3/5");
  });

  it("does not show conversation UI for non-conversation waiting nodes", () => {
    const results = [
      makeResult({
        nodeId: "n1",
        nodeLabel: "My Form",
        nodeType: "form",
        nodeCategory: "presentation",
        status: "waiting_for_input",
        outputData: null,
      }),
    ];

    render(
      <ResultTimeline
        results={results}
        selectedId={null}
        onSelect={vi.fn()}
        conversationMessages={[]}
        selectedConversationItemIndex={null}
        onSelectConversationItem={vi.fn()}
        isLiveConversation={true}
      />,
    );

    expect(screen.getByText("My Form")).toBeDefined();
    // Should NOT show robot emoji (not a conversation node)
    expect(screen.queryByText("🤖")).toBeNull();
  });

  it("auto-selects first result when nothing selected", () => {
    const onSelect = vi.fn();
    const results = [makeResult({ nodeId: "first" })];

    render(
      <ResultTimeline results={results} selectedId={null} onSelect={onSelect} conversationMessages={[]} selectedConversationItemIndex={null} onSelectConversationItem={vi.fn()} isLiveConversation={false} />,
    );

    expect(onSelect).toHaveBeenCalledWith("first");
  });

  // spec/conventions/conversation-thread.md §9.10 CT-S18 (e) — §9.6 "적용 surface"
  // 는 🔎 `rag` 행이 conversation Preview 와 **본 실행 트리 timeline 양쪽**에
  // 동시에 나타날 것을 강제한다. 한쪽만 주입하면 두 surface 가 공유하는
  // `selectedConversationItemIndex` 가 어긋나 선택이 다른 항목을 가리킨다.
  it("CT-S18(e): 완료된 대화 노드 expand 시 🔎 rag 행이 실행 트리 timeline 에도 나타난다", () => {
    const aiAgentResult = makeResult({
      nodeId: "ai-1",
      nodeLabel: "AI Agent",
      nodeType: "ai_agent",
      nodeCategory: "ai",
      status: "completed",
      outputData: ctS18RagAndToolSameTurn.outputData as never,
    });

    render(
      <ResultTimeline
        results={[aiAgentResult]}
        selectedId="ai-1"
        onSelect={vi.fn()}
        conversationMessages={[]}
        selectedConversationItemIndex={null}
        onSelectConversationItem={vi.fn()}
        isLiveConversation={false}
      />,
    );

    // 노드 행 클릭으로 대화 항목 expand.
    fireEvent.click(screen.getByText("AI Agent"));

    // 🔎 행의 chip — 같은 호출의 🔧 도구 행과 별개로 존재해야 한다.
    expect(screen.getByText(/KB · 2개 청크/)).toBeDefined();
    // 문서명이 dedup 되어 노출 (📚 chip·References 탭과 동일 sources).
    expect(screen.getByText(/환불\.md · 약관\.md/)).toBeDefined();
    // 도구 행은 그대로 — rag 가 도구를 대체하지 않는다.
    expect(screen.getByText(CT_S18_KB_TOOL)).toBeDefined();
    // AI 응답 행의 📚 수는 🔎 행과 같은 ragSources 로 센다(Inv-9).
    // AI 응답 행 범위로 좁혀 `ragChunks` 배선을 본다. 응답 본문에서 위로 올라가며
    // 처음 만나는 "📚" 를 가진 조상이 그 행이다(🔎 행·다른 칩과 섞이지 않는다).
    let row: HTMLElement | null = screen.getByText("환불은 7일 이내입니다");
    while (row && !within(row).queryByText(/^📚/)) row = row.parentElement;
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText("📚 2")).toBeDefined();
    expect(within(row as HTMLElement).queryByText(/KB · 2개 청크/)).toBeNull();
  });

  it("앞 메시지가 지워진 대화에서도 🔎 rag 행을 맞는 답 앞에 보인다", () => {
    const chunk = (id: string, name: string) => ({
      chunkId: id,
      documentId: `d-${id}`,
      documentName: name,
      content: "",
      score: 0.9,
    });
    render(
      <ResultTimeline
        results={[
          makeResult({
            nodeId: "ai-3",
            nodeLabel: "AI Agent",
            nodeType: "ai_agent",
            nodeCategory: "ai",
            status: "completed",
            outputData: {
              config: { mode: "multi_turn" },
              output: {
                result: {
                  endReason: "user_ended",
                  turnCount: 9,
                  messages: [
                    { role: "user", content: "요금은?" },
                    { role: "assistant", content: "월 3만원입니다" },
                  ],
                },
              },
              meta: {
                interactionType: "ai_conversation",
                inputTokens: 1,
                outputTokens: 1,
                turnDebug: [
                  { turnIndex: 8, llmCalls: [], ragSources: [chunk("c1", "환불.md")] },
                  { turnIndex: 9, llmCalls: [], ragSources: [chunk("c2", "요금.md")] },
                ],
              },
              status: "ended",
            } as never,
          }),
        ]}
        selectedId="ai-3"
        onSelect={vi.fn()}
        conversationMessages={[]}
        selectedConversationItemIndex={null}
        onSelectConversationItem={vi.fn()}
        isLiveConversation={false}
      />,
    );
    fireEvent.click(screen.getByText("AI Agent"));

    expect(screen.getByText(/요금\.md/)).toBeDefined();
    expect(screen.queryByText(/환불\.md/)).toBeNull();
  });

  it("대기하는 노드의 🔎 행을 다른 노드 실행의 답에 붙이지 않는다", () => {
    const { container } = render(
      <ResultTimeline
        results={[
          makeResult({
            nodeId: "ai-4",
            nodeLabel: "AI Agent",
            nodeType: "ai_agent",
            nodeCategory: "ai",
            status: "waiting_for_input",
            outputData: {
              config: { mode: "multi_turn", maxTurns: 5 },
              output: { result: { turnCount: 1, messages: [] } },
              status: "waiting_for_input",
              meta: {
                interactionType: "ai_conversation",
                model: "gpt-4o",
                turnDebug: [
                  {
                    turnIndex: 1,
                    llmCalls: [],
                    ragSources: [
                      {
                        chunkId: "c1",
                        documentId: "d-c1",
                        documentName: "환불.md",
                        content: "",
                        score: 0.9,
                      },
                    ],
                  },
                ],
              },
            } as never,
          }),
        ]}
        selectedId="ai-4"
        onSelect={vi.fn()}
        conversationMessages={[
          { type: "user", content: "안녕하세요", turnIndex: 1, isFromOtherRow: true },
          { type: "assistant", content: "연결할게요", turnIndex: 1, isFromOtherRow: true },
          { type: "assistant", content: "환불을 도와드릴게요", turnIndex: 1 },
        ]}
        selectedConversationItemIndex={null}
        onSelectConversationItem={vi.fn()}
        isLiveConversation
      />,
    );

    const text = container.textContent ?? "";
    expect(text.match(/KB · /g)).toHaveLength(1);
    expect(text.indexOf("KB · ")).toBeGreaterThan(text.indexOf("연결할게요"));
  });

  it("CT-S19: turnDebug 가 없으면 실행 트리 timeline 에 🔎 행이 없다", () => {
    const aiAgentResult = makeResult({
      nodeId: "ai-2",
      nodeLabel: "AI Agent",
      nodeType: "ai_agent",
      nodeCategory: "ai",
      status: "completed",
      outputData: ctS19NoTurnDebug.outputData as never,
    });

    render(
      <ResultTimeline
        results={[aiAgentResult]}
        selectedId="ai-2"
        onSelect={vi.fn()}
        conversationMessages={[]}
        selectedConversationItemIndex={null}
        onSelectConversationItem={vi.fn()}
        isLiveConversation={false}
      />,
    );

    fireEvent.click(screen.getByText("AI Agent"));

    expect(screen.queryByText(/KB ·/)).toBeNull();
    // 나머지 turn 은 정상 렌더 — 결측이 레이아웃을 깨지 않는다 (§9.12).
    expect(screen.getByText(/안녕/)).toBeDefined();
  });

  // spec/conventions/conversation-thread.md §9.6 "적용 surface" + Inv-5 (§9.9):
  // 좌측 실행 트리 timeline 도 conversation Preview 와 동일한 tool-call group
  // 정책을 따른다. 사용자 보고 (스크린샷 2026-05-19 오후 1:55): blank intermediate
  // assistant + 후행 tool 이 평면 노출돼 우측 Preview 와 시각 차이가 발생.
  // 본 케이스는 그 회귀를 차단한다.
  it("live 대화 노드 expand 시 blank intermediate assistant + tool 이 parent-child tree 로 묶인다 (Inv-5)", () => {
    const aiAgentResult = makeResult({
      nodeId: "ai-1",
      nodeLabel: "AI Agent",
      nodeType: "ai_agent",
      nodeCategory: "ai",
      status: "waiting_for_input",
      outputData: {
        interactionType: "ai_conversation",
        conversationConfig: { turnCount: 1, maxTurns: 5 },
      },
    });
    const conversationMessages = [
      { type: "user" as const, content: "지금 진열된 상품 알려줘", turnIndex: 1 },
      {
        type: "assistant" as const,
        content: "",
        turnIndex: 1,
        assistantToolCalls: [{ name: "mcp_product_list", arguments: "{}" }],
      },
      {
        type: "tool" as const,
        content: "mcp_product_list",
        turnIndex: 1,
        toolCallId: "c1",
        toolStatus: "success" as const,
      },
      {
        type: "assistant" as const,
        content: "현재 진열되어 판매 중인 상품은 ...",
        turnIndex: 1,
      },
    ];

    render(
      <ResultTimeline
        results={[aiAgentResult]}
        selectedId="ai-1"
        onSelect={vi.fn()}
        conversationMessages={conversationMessages}
        selectedConversationItemIndex={null}
        onSelectConversationItem={vi.fn()}
        isLiveConversation
      />,
    );

    // parent chip 헤더: "AI" + "1개 도구 호출" 노출. blank 봇 버블 단독 미노출.
    expect(screen.getByText("AI")).toBeDefined();
    expect(screen.getByText("1개 도구 호출")).toBeDefined();
    // child tool 도 정상 표시.
    expect(screen.getByText("mcp_product_list")).toBeDefined();
    // final assistant 본문은 그대로 표시.
    expect(screen.getByText(/현재 진열되어/)).toBeDefined();
  });

  describe("AI 응답 행의 🔧 도구 호출 수", () => {
    const TOOL_CALLS = [
      { id: "c1", name: "search", arguments: "{}" },
      { id: "c2", name: "lookup", arguments: "{}" },
    ];

    function renderConversation(items: ConversationItem[]) {
      return render(
        <ResultTimeline
          results={[
            makeResult({
              nodeId: "ai-1",
              nodeLabel: "AI Agent",
              nodeType: "ai_agent",
              nodeCategory: "ai",
              status: "waiting_for_input",
              outputData: {
                interactionType: "ai_conversation",
                conversationConfig: { turnCount: 1, maxTurns: 5 },
              },
            }),
          ]}
          selectedId="ai-1"
          onSelect={vi.fn()}
          conversationMessages={items}
          selectedConversationItemIndex={null}
          onSelectConversationItem={vi.fn()}
          isLiveConversation
        />,
      );
    }

    it("대기 이벤트의 스레드와 저장된 메시지가 같은 수를 보인다", () => {
      const fromThread = threadTurnsToConversationItems([
        { source: "ai_user", text: "찾아줘" },
        { source: "ai_assistant", text: "찾아볼게요", toolCalls: TOOL_CALLS },
      ] as Parameters<typeof threadTurnsToConversationItems>[0]);
      const fromMessages = messagesToConversationItems([
        { role: "user", content: "찾아줘" },
        { role: "assistant", content: "찾아볼게요", toolCalls: TOOL_CALLS },
      ]);

      for (const items of [fromThread, fromMessages]) {
        const { unmount } = renderConversation(items);
        expect(screen.getByText("찾아볼게요")).toBeDefined();
        expect(screen.getByText("🔧 2")).toBeDefined();
        unmount();
      }
    });

    it("도구를 부르지 않은 답에는 수를 보이지 않는다", () => {
      renderConversation([
        {
          type: "assistant",
          content: "안녕하세요",
          turnIndex: 1,
          assistantToolCalls: [],
          metadata: { ragChunks: 3 },
        },
      ]);

      expect(screen.getByText("📚 3")).toBeDefined();
      expect(screen.queryByText(/🔧/)).toBeNull();
    });
  });

  // CLE-EXEC-RUN-DRAWER 「라이프사이클 · 노드 취소」 — cancelled 는 종료 상태라 running 스피너로
  // 그리지 않는다(NERV Task CLE-T-99QHNG).
  it("cancelled 노드는 회색 Ban 아이콘으로 그리고 스피너를 쓰지 않는다", () => {
    const { container } = render(
      <ResultTimeline results={[makeResult({ status: "cancelled", nodeLabel: "Sub" })]} selectedId={null} onSelect={vi.fn()} conversationMessages={[]} selectedConversationItemIndex={null} onSelectConversationItem={vi.fn()} isLiveConversation={false} />,
    );

    expect(container.querySelector(".lucide-ban")).not.toBeNull();
    expect(container.querySelector(".lucide-loader-circle")).toBeNull();

    // 위 부재 단언이 클래스 이름을 잘못 짚어 늘 통과하지 않도록 running 행의 스피너로 대조한다.
    const running = render(
      <ResultTimeline results={[makeResult({ status: "running", nodeLabel: "Run" })]} selectedId={null} onSelect={vi.fn()} conversationMessages={[]} selectedConversationItemIndex={null} onSelectConversationItem={vi.fn()} isLiveConversation={false} />,
    );
    expect(running.container.querySelector(".lucide-loader-circle")).not.toBeNull();
  });
});
