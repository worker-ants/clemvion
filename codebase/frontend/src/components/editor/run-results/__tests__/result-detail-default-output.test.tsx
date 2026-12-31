/**
 * 에러가 나서 기본 출력으로 대신 끝난 노드의 결과 상세(REQ-NODEUI-031).
 *
 * 안내를 고르는 곳이 `ResultDetail` 이라 그 화면째로 그려 본다. 렌더러만 따로 그리면 실제 화면이 그
 * 렌더러를 쓰지 않아도 시험이 통과한다.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { ResultDetail } from "../result-detail";
import type { NodeResult } from "@/lib/stores/execution-store";
import { useLocaleStore } from "@/lib/stores/locale-store";

vi.mock("@/lib/websocket/ws-client", () => ({
  getWsClient: () => ({ emit: vi.fn(), once: vi.fn(), isConnected: () => true }),
}));

const NOTICE = "에러가 나서 기본 출력을 대신 썼어요.";
const ERROR = "upstream timed out";
/** 오류 탭은 문구를 JSON 문자열(따옴표 포함)로 보인다. */
const SHOWN_ERROR = new RegExp(ERROR);

function renderDetail(over: Partial<NodeResult>) {
  return render(
    <ResultDetail
      result={{
        nodeId: "http-1",
        nodeLabel: "주문 조회",
        nodeType: "http_request",
        nodeCategory: "integration",
        status: "completed",
        outputData: { fallback: true },
        ...over,
      }}
      isWaitingForm={false}
      formConfig={null}
      isWaitingButtons={false}
      buttonConfig={null}
      isWaitingConversation={false}
      conversationConfig={null}
      conversationMessages={[]}
      selectedConversationItemIndex={null}
      isWaitingAiResponse={false}
      onFormSubmit={vi.fn()}
      onButtonClick={vi.fn()}
      onConversationEnd={vi.fn()}
      executionId="exec-1"
    />,
  );
}

describe("ResultDetail: 기본 출력으로 끝난 노드", () => {
  const initialLocale = useLocaleStore.getState().locale;
  beforeEach(() => useLocaleStore.setState({ locale: "ko" }));
  afterEach(() => useLocaleStore.setState({ locale: initialLocale }));

  it("안내와 원래 에러를 함께 보인다", () => {
    renderDetail({ error: ERROR });
    expect(screen.getByRole("note")).toHaveTextContent(NOTICE);
    expect(screen.getByText(SHOWN_ERROR)).toBeInTheDocument();
  });

  it("에러 문구가 비어 있어도 안내한다", () => {
    renderDetail({ error: "" });
    expect(screen.getByRole("note")).toHaveTextContent(NOTICE);
  });

  it("실패한 노드에는 안내를 붙이지 않는다", () => {
    renderDetail({ status: "failed", error: ERROR });
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(screen.getByText(SHOWN_ERROR)).toBeInTheDocument();
  });

  it("에러 없이 끝난 노드에는 안내가 없다", () => {
    renderDetail({});
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });
});
