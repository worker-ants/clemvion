/**
 * 실행 결과 화면의 노드 에러 문구. 한국어 로케일이면 에러 코드로 고른 한국어 문구를, 매핑이 없거나 영어
 * 로케일이면 백엔드가 보낸 영문 메시지를 보인다(CLE-UI-I18N-BACKEND 규칙 5).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ResultDetail } from "../result-detail";
import { ConversationTimelineItem } from "../conversation-timeline-item";
import { GenericRenderer } from "../renderers/generic-renderer";
import { ERROR_KO } from "@/lib/i18n/backend-labels";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type { ConversationItem, NodeResult } from "@/lib/stores/execution-store";

vi.mock("@/lib/websocket/ws-client", () => ({
  getWsClient: () => ({ emit: vi.fn(), once: vi.fn(), isConnected: () => true }),
}));
vi.mock("@/lib/api/sop-trace", () => ({
  sopTraceApi: { listAll: vi.fn(() => Promise.resolve([])) },
}));
vi.mock("@/lib/node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return {
    getNodeDefinition: (type: string) =>
      type === "sop_agent"
        ? { label: "SOP Agent", category: "ai", ...NODE_CAPABILITIES[type] }
        : { label: "Code", category: "data" },
    getCategoryColor: () => "#10B981",
  };
});

const MESSAGE = "Backend message for this run.";
const MAPPED_CODE = "SOP_TURN_FAILED";
// ERROR_KO 에 없는 합성 코드. 실제 코드를 쓰면 그 코드에 문구를 추가할 때 이 테스트가 깨진다.
const UNMAPPED_CODE = "UNMAPPED_TEST_CODE";

const detailProps = {
  isWaitingForm: false,
  formConfig: null,
  isWaitingButtons: false,
  buttonConfig: null,
  isWaitingConversation: false,
  conversationConfig: null,
  conversationMessages: [],
  selectedConversationItemIndex: null,
  isWaitingAiResponse: false,
  executionId: "exec-1",
  onFormSubmit: vi.fn(),
  onButtonClick: vi.fn(),
  onConversationEnd: vi.fn(),
};

function failedNode(errorCode: string, over: Partial<NodeResult> = {}): NodeResult {
  return {
    nodeId: "n1",
    nodeLabel: "Failed Node",
    nodeType: "code",
    nodeCategory: "data",
    status: "failed",
    error: MESSAGE,
    errorCode,
    outputData: null,
    ...over,
  };
}

function systemErrorItem(code: string): ConversationItem {
  return {
    type: "system_error",
    content: MESSAGE,
    turnIndex: 0,
    systemError: {
      code,
      message: MESSAGE,
      retryable: false,
      nodeId: "n1",
      nodeLabel: "Failed Node",
    },
  };
}

/** 대화가 있는 SOP 에이전트가 에러로 끝난 결과 상세. `selected` 는 고른 대화 항목의 번호다. */
function renderConversation(code: string, selected: number | null) {
  render(
    <ResultDetail
      {...detailProps}
      result={failedNode(code, {
        nodeType: "sop_agent",
        nodeCategory: "ai",
        outputData: {
          config: { procedureBookId: "book-1" },
          output: {
            result: {
              messages: [{ role: "user", content: "hi" }],
              turnCount: 1,
              endReason: "error",
            },
            error: { code, message: MESSAGE },
          },
          meta: { interactionType: "ai_conversation" },
          port: "error",
          status: "ended",
        },
      })}
      conversationMessages={[
        { type: "user", content: "hi", turnIndex: 1 },
        systemErrorItem(code),
      ]}
      selectedConversationItemIndex={selected}
    />,
  );
}

const SCREENS: Array<[name: string, renderScreen: (code: string) => void]> = [
  ["대화 에러 줄", (code) => renderConversation(code, null)],
  ["대화 에러 상세", (code) => renderConversation(code, 1)],
  [
    "실행 목록의 대화 에러 항목",
    (code) =>
      render(
        <ConversationTimelineItem
          item={systemErrorItem(code)}
          isSelected={false}
          onClick={vi.fn()}
        />,
      ),
  ],
  [
    "기본 미리보기",
    (code) => render(<GenericRenderer result={failedNode(code)} previewOnly />),
  ],
];

describe("실행 결과 화면의 노드 에러 문구", () => {
  const initialLocale = useLocaleStore.getState().locale;
  beforeEach(() => useLocaleStore.setState({ locale: "ko" }));
  afterEach(() => useLocaleStore.setState({ locale: initialLocale }));

  describe.each(SCREENS)("%s", (_name, renderScreen) => {
    it("한국어 로케일: 매핑이 있는 코드는 한국어 문구", () => {
      renderScreen(MAPPED_CODE);
      expect(screen.getByText(ERROR_KO[MAPPED_CODE])).toBeDefined();
      expect(screen.queryByText(MESSAGE)).toBeNull();
    });

    it("한국어 로케일: 매핑이 없는 코드는 영문 메시지", () => {
      renderScreen(UNMAPPED_CODE);
      expect(screen.getByText(MESSAGE)).toBeDefined();
    });

    it("영어 로케일: 매핑이 있는 코드도 영문 메시지", () => {
      useLocaleStore.setState({ locale: "en" });
      renderScreen(MAPPED_CODE);
      expect(screen.getByText(MESSAGE)).toBeDefined();
      expect(screen.queryByText(ERROR_KO[MAPPED_CODE])).toBeNull();
    });
  });

  it("대화 에러 줄의 툴팁도 같은 문구다", () => {
    renderConversation(MAPPED_CODE, null);
    expect(screen.getByTitle(ERROR_KO[MAPPED_CODE])).toBeDefined();
    expect(screen.queryByTitle(MESSAGE)).toBeNull();
  });

  describe("오류 탭", () => {
    const ORIGINAL_LABEL = { ko: "원문 메시지", en: "Original message" };
    const renderErrorTab = (code: string) =>
      render(<ResultDetail {...detailProps} result={failedNode(code)} />);

    it("한국어 로케일: 한국어 문구를 보이고 원문 메시지를 아래에 함께 보인다", () => {
      renderErrorTab(MAPPED_CODE);
      const translated = screen.getByText(JSON.stringify(ERROR_KO[MAPPED_CODE]));
      const original = screen.getByText(JSON.stringify(MESSAGE));
      expect(screen.getByText(ORIGINAL_LABEL.ko)).toBeDefined();
      expect(
        translated.compareDocumentPosition(original) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("한국어 로케일: 매핑이 없는 코드는 영문 메시지만 보인다", () => {
      renderErrorTab(UNMAPPED_CODE);
      expect(screen.getByText(JSON.stringify(MESSAGE))).toBeDefined();
      expect(screen.queryByText(ORIGINAL_LABEL.ko)).toBeNull();
    });

    it("영어 로케일: 영문 메시지만 보인다", () => {
      useLocaleStore.setState({ locale: "en" });
      renderErrorTab(MAPPED_CODE);
      expect(screen.getByText(JSON.stringify(MESSAGE))).toBeDefined();
      expect(screen.queryByText(ORIGINAL_LABEL.en)).toBeNull();
      expect(screen.queryByText(JSON.stringify(ERROR_KO[MAPPED_CODE]))).toBeNull();
    });

    it("다른 탭으로 옮겼다 돌아와도 한국어 문구다", () => {
      renderErrorTab(MAPPED_CODE);
      fireEvent.click(screen.getByText("출력"));
      fireEvent.click(screen.getByText("오류"));
      expect(
        screen.getByText(JSON.stringify(ERROR_KO[MAPPED_CODE])),
      ).toBeDefined();
    });
  });
});
