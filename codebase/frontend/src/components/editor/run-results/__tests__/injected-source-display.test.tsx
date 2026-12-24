import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ConversationInspector } from "../conversation-inspector";
import {
  messagesToConversationItems,
  threadTurnsToConversationItems,
  type ConversationTurn,
} from "@/lib/conversation/conversation-utils";
import type {
  ConversationItem,
  NodeResult,
} from "@/lib/stores/execution-store";

// 앞 노드의 버튼 클릭 · 폼 제출을 AI 노드의 저장된 메시지와 `execution.ai_message` 에는 접두가 붙은 사용자
// 메시지로 싣고, 입력 대기 스냅샷에는 `presentation_user` 턴으로 싣는다. 두 경로를 같은 화면으로 그려 견준다
// (CLE-EXEC-PREVIEW-RENDER 「주입된 메시지의 표시」).
const result: NodeResult = {
  nodeId: "ai-1",
  nodeLabel: "AI Agent",
  nodeType: "ai_agent",
  nodeCategory: "ai",
  status: "running",
  duration: 0,
  outputData: null,
};

afterEach(cleanup);

/** 카드 하나를 그려 헤더(노드 이름 · 라벨)와 본문의 글을 돌려준다. */
function renderCard(
  items: ConversationItem[],
  selectedItemIndex: number | null,
): string {
  const { container, unmount } = render(
    <ConversationInspector
      result={result}
      conversationMessages={items}
      selectedItemIndex={selectedItemIndex}
      isLive={false}
      isWaitingAiResponse={false}
      conversationConfig={null}
      onSendMessage={vi.fn(() => true)}
      onEndConversation={vi.fn()}
    />,
  );
  const text = container.textContent ?? "";
  unmount();
  return text;
}

const turn = (overrides: Partial<ConversationTurn>): ConversationTurn => ({
  seq: 0,
  nodeId: "src-1",
  nodeLabel: "주문 확인",
  nodeType: "template",
  source: "presentation_user",
  text: "",
  ...overrides,
});

/** 백엔드가 같은 턴을 AI 메시지 목록에 넣는 모양. */
const stored = ({ nodeLabel, text }: ConversationTurn) =>
  messagesToConversationItems([
    { role: "user", content: `[from ${nodeLabel}] ${text}`, source: "injected" },
  ]);

describe("주입된 메시지의 표시 — 저장 경로와 실시간 경로", () => {
  it.each([
    [
      "버튼 클릭",
      turn({
        text: "clicked: [user-input]환불할게요[/user-input]",
        interactionType: "button_click",
        data: { buttonId: "refund", buttonLabel: "환불할게요" },
      }),
    ],
    [
      "링크 이동",
      turn({
        text: "continued: [user-input]https://example.com/a?b=1[/user-input]",
        interactionType: "button_continue",
        data: { buttonId: "go", url: "https://example.com/a?b=1" },
      }),
    ],
    [
      "주소가 없는 링크 이동",
      turn({
        text: "continued",
        interactionType: "button_continue",
        data: { buttonId: "go" },
      }),
    ],
    [
      "필드가 없는 폼 제출",
      turn({
        nodeType: "form",
        text: "",
        interactionType: "form_submitted",
        data: {},
      }),
    ],
  ])("%s 은 요약과 상세의 글이 같다", (_name, source) => {
    const live = threadTurnsToConversationItems([source]);
    const fromStored = stored(source);

    expect(renderCard(live, null)).toContain("주문 확인");
    expect(renderCard(fromStored, null)).toBe(renderCard(live, null));
    expect(renderCard(fromStored, 0)).toBe(renderCard(live, 0));
  });

  // 저장된 글은 필드 값을 한 줄로 이은 것이라 필드별로 다시 나눌 수 없다.
  it("폼 제출은 노드 이름과 라벨이 같고 본문은 값을 한 줄로 보인다", () => {
    const source = turn({
      nodeType: "form",
      text: "[user-input]name=Alice, memo=a, b=c[/user-input]",
      interactionType: "form_submitted",
      data: { name: "Alice", memo: "a, b=c" },
    });
    const live = threadTurnsToConversationItems([source]);
    const header = renderCard(live, 0).split("nameAlice")[0];
    expect(header).toContain("주문 확인");

    expect(renderCard(stored(source), 0)).toBe(
      `${header}name=Alice, memo=a, b=c`,
    );
    expect(renderCard(stored(source), null)).toContain(
      "name=Alice, memo=a, b=c",
    );
  });

  it("무엇을 했는지 알 수 없는 글은 노드 이름과 글만 보인다", () => {
    const items = messagesToConversationItems([
      { role: "user", content: "[from 옛 폼] 이름=홍길동", source: "injected" },
    ]);

    expect(renderCard(items, 0)).toBe("🧩옛 폼이름=홍길동");
    expect(renderCard(items, null)).not.toMatch(/버튼 클릭|button clicked/i);
  });

  it("말풍선이 아니라 카드로 그린다", () => {
    render(
      <ConversationInspector
        result={result}
        conversationMessages={stored(
          turn({ text: "clicked: [user-input]환불할게요[/user-input]" }),
        )}
        selectedItemIndex={null}
        isLive={false}
        isWaitingAiResponse={false}
        conversationConfig={null}
        onSendMessage={vi.fn(() => true)}
        onEndConversation={vi.fn()}
      />,
    );

    expect(screen.getByText("🧩")).toBeInTheDocument();
    expect(screen.queryByText(/👤/)).toBeNull();
    expect(screen.queryByText(/\[from/)).toBeNull();
  });
});
