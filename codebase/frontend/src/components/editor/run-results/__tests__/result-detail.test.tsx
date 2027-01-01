import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ResultDetail } from "../result-detail";
import {
  useExecutionStore,
  type ConversationItem,
  type NodeResult,
} from "@/lib/stores/execution-store";
import { applyExecutionSnapshot } from "@/lib/websocket/apply-execution-snapshot";
import { makeSystemErrorItem } from "@/lib/websocket/execution-event-payload";
import type { ExecutionData } from "@/lib/api/executions";
import {
  resetWorkspaceViewer,
  seedWorkspaceViewer,
} from "@/test/seed-workspace-viewer";
import {
  ctS15RetryableFailedConversation,
  ctS16NonRetryableFailedConversation,
  ctS17HistoryFailedConversation,
  ctS18RagAndToolSameTurn,
  ctS19NoTurnDebug,
} from "./fixtures/conversation-scenarios";

// Mock ws-client. 기본은 연결된 소켓이다. 끊긴 소켓이 필요한 테스트가 `mockReturnValue(false)` 로 바꾸고
// 파일 전체의 `afterEach` 가 되돌린다.
const { wsEmitMock, wsIsConnectedMock } = vi.hoisted(() => ({
  wsEmitMock: vi.fn(),
  wsIsConnectedMock: vi.fn(() => true),
}));
vi.mock("@/lib/websocket/ws-client", () => ({
  getWsClient: () => ({
    emit: wsEmitMock,
    once: vi.fn(),
    isConnected: wsIsConnectedMock,
  }),
}));
afterEach(() => {
  wsIsConnectedMock.mockReturnValue(true);
});

// 실행을 이어 가는 입력은 편집자 이상에게만 열린다(REQ-WSPACE-075). 뷰어 화면은 `result-detail-read-only.test.tsx` 가 본다.
beforeEach(() => {
  seedWorkspaceViewer("editor");
});
afterEach(() => {
  resetWorkspaceViewer();
});

// 소켓이 끊기면 submit_form 은 REST 재개로 보낸다.
const { continueExecutionMock } = vi.hoisted(() => ({
  continueExecutionMock: vi.fn(),
}));
vi.mock("@/lib/api/executions", () => ({
  executionsApi: { continueExecution: continueExecutionMock },
}));

// Mock node-definitions
const { listAllSopTrace } = vi.hoisted(() => ({ listAllSopTrace: vi.fn() }));
vi.mock("@/lib/api/sop-trace", () => ({
  sopTraceApi: { listAll: listAllSopTrace },
}));

vi.mock("@/lib/node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return {
    getNodeDefinition: (type: string) => {
      const defs: Record<string, { label: string; category: string }> = {
        http_request: { label: "HTTP Request", category: "integration" },
        table: { label: "Table", category: "presentation" },
        form: { label: "Form", category: "presentation" },
        template: { label: "Template", category: "presentation" },
        carousel: { label: "Carousel", category: "presentation" },
        ai_agent: { label: "AI Agent", category: "ai" },
        information_extractor: { label: "Information Extractor", category: "ai" },
      };
      return defs[type] && { ...defs[type], ...NODE_CAPABILITIES[type] };
    },
    getCategoryColor: (category: string) => {
      const colors: Record<string, string> = {
        integration: "#F97316",
        presentation: "#EC4899",
        ai: "#10B981",
      };
      return colors[category] ?? "#6B7280";
    },
  };
});

const defaultProps = {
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

function makeResult(overrides: Partial<NodeResult> = {}): NodeResult {
  return {
    nodeId: "n1",
    nodeLabel: "My Node",
    nodeType: "http_request",
    nodeCategory: "integration",
    status: "completed",
    duration: 250,
    outputData: { statusCode: 200, body: { data: "test" } },
    ...overrides,
  };
}

describe("ResultDetail", () => {
  it("shows placeholder when no result selected", () => {
    render(
      <ResultDetail
        result={null}
        {...defaultProps}
      />,
    );

    expect(screen.getByText("Select a node to view details")).toBeDefined();
  });

  it("renders header with node label and status", () => {
    render(
      <ResultDetail
        result={makeResult()}
        {...defaultProps}
      />,
    );

    expect(screen.getByText("My Node")).toBeDefined();
    expect(screen.getAllByText("250ms").length).toBeGreaterThanOrEqual(1);
  });

  describe("tabs for completed nodes", () => {
    it("shows Input and Output tabs for non-presentation completed nodes", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "http_request",
            nodeCategory: "integration",
            outputData: { statusCode: 200 },
          })}
          {...defaultProps}
        />,
      );

      expect(screen.getByText("입력")).toBeDefined();
      expect(screen.getByText("출력")).toBeDefined();
      // Preview tab should NOT be shown for non-presentation nodes
      expect(screen.queryByText("미리보기")).toBeNull();
    });

    it("shows Preview, Input, Output tabs for presentation completed nodes", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "table",
            nodeCategory: "presentation",
            outputData: {
              rows: [{ name: "Alice", score: 95 }],
              columns: ["name", "score"],
            },
          })}
          {...defaultProps}
        />,
      );

      // Tab buttons exist
      expect(screen.getAllByText("미리보기").length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText("입력")).toBeDefined();
      expect(screen.getByText("출력")).toBeDefined();
    });

    it("defaults to Preview tab for presentation nodes with outputData", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "table",
            nodeCategory: "presentation",
            outputData: {
              rows: [{ name: "Alice" }],
              columns: ["name"],
            },
          })}
          {...defaultProps}
        />,
      );

      // Preview tab should be active, showing table content
      expect(screen.getByText("Alice")).toBeDefined();
    });

    it("defaults to Output tab for non-presentation nodes", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "http_request",
            nodeCategory: "integration",
            outputData: { statusCode: 200 },
          })}
          {...defaultProps}
        />,
      );

      // Output tab should be active, showing JSON
      expect(screen.getByText(/statusCode/)).toBeDefined();
    });

    it("defaults to Error tab when node has error", () => {
      render(
        <ResultDetail
          result={makeResult({
            status: "failed",
            error: "Connection timeout",
            outputData: null,
          })}
          {...defaultProps}
        />,
      );

      expect(screen.getByText("오류")).toBeDefined();
      expect(screen.getByText(/Connection timeout/)).toBeDefined();
    });

    it("switches tabs on click", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "http_request",
            nodeCategory: "integration",
            outputData: { statusCode: 200 },
            inputData: { url: "https://example.com" },
          })}
          {...defaultProps}
        />,
      );

      // Default is Output tab
      expect(screen.getByText(/statusCode/)).toBeDefined();

      // Switch to Input tab
      fireEvent.click(screen.getByText("입력"));
      expect(screen.getByText(/example\.com/)).toBeDefined();
    });

    it("shows loading message when inputData is not yet available", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "http_request",
            nodeCategory: "integration",
            outputData: { statusCode: 200 },
          })}
          {...defaultProps}
        />,
      );

      // Switch to Input tab
      fireEvent.click(screen.getByText("입력"));
      expect(screen.getByText("입력 데이터 로드 중...")).toBeDefined();
    });
  });

  it("renders template preview in Preview tab for template nodes", () => {
    render(
      <ResultDetail
        result={makeResult({
          nodeType: "template",
          nodeCategory: "presentation",
          outputData: {
            config: { outputFormat: "text" },
            output: { rendered: "Score: 95, User: Alice" },
          },
        })}
        {...defaultProps}
      />,
    );

    // "Preview (text)" heading is hidden in previewOnly mode (tab itself is Preview)
    expect(screen.getByText("Score: 95, User: Alice")).toBeDefined();
  });

  it("renders form UI when waiting for input", () => {
    render(
      <ResultDetail
        result={makeResult({
          nodeType: "form",
          nodeCategory: "presentation",
          status: "waiting_for_input",
        })}
        {...defaultProps}
        isWaitingForm={true}
        formConfig={{
          title: "Approval Form",
          fields: [{ name: "approved", type: "checkbox", label: "Approve" }],
        }}
      />,
    );

    expect(screen.getByText("Approval Form")).toBeDefined();
    expect(screen.getByText("Submit")).toBeDefined();
  });

  it("renders conversation inside Preview tab for completed multi-turn information extractor and keeps Output/Config accessible", () => {
    render(
      <ResultDetail
        result={makeResult({
          nodeType: "information_extractor",
          nodeCategory: "ai",
          status: "completed",
          outputData: {
            config: { schema: {}, mode: "multi_turn" },
            output: {
              extracted: { name: "Alice" },
              messages: [
                { role: "user", content: "My name is Alice" },
                { role: "assistant", content: "Got it, Alice." },
              ],
              endReason: "completed",
              turnCount: 1,
            },
            meta: {
              model: "test-model",
              interactionType: "ai_conversation",
            },
          },
        })}
        {...defaultProps}
      />,
    );

    // Conversation is now rendered inside the Preview tab, so all standard
    // tabs remain accessible to the user.
    expect(screen.getByRole("button", { name: "미리보기" })).toBeDefined();
    expect(screen.getByRole("button", { name: "입력" })).toBeDefined();
    expect(screen.getByRole("button", { name: "출력" })).toBeDefined();
    expect(screen.getByRole("button", { name: "설정" })).toBeDefined();
    expect(screen.getByText("My name is Alice")).toBeDefined();
  });

  it("shows tabs for single-turn ai agent nodes", () => {
    render(
      <ResultDetail
        result={makeResult({
          nodeType: "ai_agent",
          nodeCategory: "ai",
          status: "completed",
          outputData: {
            config: {},
            output: { response: "Hello" },
            meta: { model: "test-model" },
          },
        })}
        {...defaultProps}
      />,
    );

    expect(screen.getByText("입력")).toBeDefined();
    expect(screen.getByText("출력")).toBeDefined();
  });

  describe("selection-driven tab visibility for AI conversation nodes", () => {
    const aiConvOutput = {
      config: { schema: [], mode: "multi_turn" },
      output: {
        extracted: { name: "Alice" },
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "hello" },
        ],
        endReason: "completed",
        turnCount: 1,
      },
      meta: { model: "gpt", interactionType: "ai_conversation" },
    };

    it("node-level view shows all tabs including LLM Usage", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "ai_agent",
            nodeCategory: "ai",
            status: "completed",
            outputData: aiConvOutput,
          })}
          {...defaultProps}
          selectedConversationItemIndex={null}
        />,
      );
      expect(
        screen.getByRole("button", { name: "미리보기" }),
      ).toBeDefined();
      expect(screen.getByRole("button", { name: "입력" })).toBeDefined();
      expect(screen.getByRole("button", { name: "출력" })).toBeDefined();
      expect(
        screen.getByRole("button", { name: "LLM 사용량" }),
      ).toBeDefined();
      expect(screen.getByRole("button", { name: "설정" })).toBeDefined();
      expect(
        screen.queryByRole("button", { name: "LLM Information" }),
      ).toBeNull();
      // Response / Request are message-level only.
      expect(screen.queryByRole("button", { name: "응답" })).toBeNull();
      expect(screen.queryByRole("button", { name: "요청" })).toBeNull();
    });

    it("user message selected → only Preview tab", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "ai_agent",
            nodeCategory: "ai",
            status: "completed",
            outputData: aiConvOutput,
          })}
          {...defaultProps}
          selectedConversationItemIndex={0}
        />,
      );
      expect(
        screen.getByRole("button", { name: "미리보기" }),
      ).toBeDefined();
      expect(screen.queryByRole("button", { name: "입력" })).toBeNull();
      expect(screen.queryByRole("button", { name: "출력" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "LLM Information" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "LLM 사용량" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "응답" })).toBeNull();
      expect(screen.queryByRole("button", { name: "요청" })).toBeNull();
      expect(screen.queryByRole("button", { name: "설정" })).toBeNull();
    });

    it("assistant message selected → Preview + Response/Request/LLM Usage", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "ai_agent",
            nodeCategory: "ai",
            status: "completed",
            outputData: aiConvOutput,
          })}
          {...defaultProps}
          selectedConversationItemIndex={1}
        />,
      );
      expect(
        screen.getByRole("button", { name: "미리보기" }),
      ).toBeDefined();
      expect(
        screen.getByRole("button", { name: "응답" }),
      ).toBeDefined();
      expect(
        screen.getByRole("button", { name: "요청" }),
      ).toBeDefined();
      expect(
        screen.getByRole("button", { name: "LLM 사용량" }),
      ).toBeDefined();
      expect(
        screen.queryByRole("button", { name: "LLM Information" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "입력" })).toBeNull();
      expect(screen.queryByRole("button", { name: "출력" })).toBeNull();
      expect(screen.queryByRole("button", { name: "설정" })).toBeNull();
    });
  });

  describe("meta / port / status tabs", () => {
    it("shows Meta tab with raw meta JSON when meta is present", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "http_request",
            nodeCategory: "integration",
            outputData: {
              config: {},
              output: { body: "ok" },
              meta: { durationMs: 123, statusCode: 200 },
            },
          })}
          {...defaultProps}
        />,
      );

      const metaTab = screen.getByRole("button", { name: "메타" });
      fireEvent.click(metaTab);
      expect(screen.getByText(/durationMs/)).toBeDefined();
      expect(screen.getByText(/statusCode/)).toBeDefined();
    });

    it("hides Meta tab when node has no meta", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "http_request",
            nodeCategory: "integration",
            outputData: {
              config: {},
              output: { body: "ok" },
            },
          })}
          {...defaultProps}
        />,
      );

      expect(screen.queryByRole("button", { name: "메타" })).toBeNull();
    });

    it("shows Port tab with the port value", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "if_else",
            nodeCategory: "logic",
            outputData: {
              config: {},
              output: { matched: true },
              port: "true",
            },
          })}
          {...defaultProps}
        />,
      );

      const portTab = screen.getByRole("button", { name: "포트" });
      fireEvent.click(portTab);
      expect(screen.getByText("true")).toBeDefined();
    });

    it("shows Status tab with the status value", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "form",
            nodeCategory: "presentation",
            status: "waiting_for_input",
            outputData: {
              config: {},
              output: null,
              status: "waiting_for_input",
            },
          })}
          {...defaultProps}
        />,
      );

      const statusTab = screen.getByRole("button", { name: "상태" });
      fireEvent.click(statusTab);
      expect(screen.getByText("waiting_for_input")).toBeDefined();
    });

    it("hides Port / Status tabs when values are absent", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "http_request",
            nodeCategory: "integration",
            outputData: {
              config: {},
              output: { body: "ok" },
              meta: { durationMs: 1 },
            },
          })}
          {...defaultProps}
        />,
      );

      expect(screen.queryByRole("button", { name: "포트" })).toBeNull();
      expect(screen.queryByRole("button", { name: "상태" })).toBeNull();
    });
  });

  // CLE-NODE-SOP-OUTPUT 「절차 추적 탭」 — sop_agent 노드 실행의 노드 수준에서만 탭을 보인다.
  describe("절차 추적 탭", () => {
    it("sop_agent 노드에 절차 추적 탭이 보이고 누르면 추적 탭을 연다", async () => {
      listAllSopTrace.mockResolvedValue([]);
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "sop_agent",
            nodeCategory: "ai",
            nodeExecutionId: "22222222-2222-4222-8222-222222222222",
            outputData: {
              config: {},
              output: {
                result: { sessionId: "11111111-1111-4111-8111-111111111111" },
              },
            },
          })}
          {...defaultProps}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "절차 추적" }));
      expect(await screen.findByText("아직 기록이 없어요")).toBeDefined();
      expect(listAllSopTrace).toHaveBeenCalledWith("exec-1", {
        sessionId: "11111111-1111-4111-8111-111111111111",
      });
    });

    it("sop_agent 가 아닌 노드에는 절차 추적 탭이 없다", () => {
      render(
        <ResultDetail
          result={makeResult({ nodeType: "ai_agent", nodeCategory: "ai" })}
          {...defaultProps}
        />,
      );
      expect(screen.queryByRole("button", { name: "절차 추적" })).toBeNull();
    });
  });

  // CLE-EXEC-RUN-DRAWER 「결과 상세 탭」 — cancelled 노드는 failed 와 같은 탭 배치를 쓰고
  // 취소는 머리의 상태 배지로 보여 준다(NERV Task CLE-T-99QHNG).
  describe("cancelled 노드", () => {
    it("DB 관측 취소(출력 · 에러 없음) — 입력 · 출력 탭이 나오고 오류 탭은 없으며 배지가 Cancelled 다", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "sub_workflow",
            nodeCategory: "flow",
            status: "cancelled",
            outputData: null,
            error: undefined,
          })}
          {...defaultProps}
        />,
      );

      expect(screen.getByRole("button", { name: "입력" })).toBeDefined();
      expect(screen.getByRole("button", { name: "출력" })).toBeDefined();
      expect(screen.queryByRole("button", { name: "오류" })).toBeNull();
      expect(screen.getByText("Cancelled")).toBeDefined();
    });

    it("abortSignal 취소(AbortError) — 오류 탭이 기본으로 열린다", () => {
      render(
        <ResultDetail
          result={makeResult({
            status: "cancelled",
            outputData: null,
            error: "The operation was aborted",
          })}
          {...defaultProps}
        />,
      );

      expect(screen.getByRole("button", { name: "오류" })).toBeDefined();
      expect(screen.getByText(/The operation was aborted/)).toBeDefined();
      expect(screen.getByText("Cancelled")).toBeDefined();
    });
  });

  it("does not show tabs for running nodes", () => {
    render(
      <ResultDetail
        result={makeResult({
          status: "running",
          outputData: null,
        })}
        {...defaultProps}
      />,
    );

    // Should not have tab buttons
    expect(screen.queryByText("입력")).toBeNull();
    expect(screen.queryByText("출력")).toBeNull();
  });

  describe("References tab + Preview chip (KB)", () => {
    // 멀티턴 AI Agent 결과: turn 1 은 KB 호출, turn 2 는 small-talk.
    // Output 탭은 RAG 섹션을 더 이상 노출하지 않고 References 탭으로 이동했다.
    function makeAiResult(): NodeResult {
      const ragChunk = (id: string, name: string) => ({
        chunkId: id,
        documentId: `d-${id}`,
        documentName: name,
        content: `preview of ${id}`,
        score: 0.85,
      });
      return makeResult({
        nodeId: "ai-1",
        nodeType: "ai_agent",
        nodeCategory: "ai",
        outputData: {
          config: { mode: "multi_turn", model: "gpt-4o" },
          output: {
            result: {
              response: "OK",
              messages: [
                { role: "user", content: "환불 정책 알려줘" },
                { role: "assistant", content: "7일 이내 환불 가능합니다." },
                { role: "user", content: "고마워" },
                { role: "assistant", content: "천만에요." },
              ],
              turnCount: 2,
              endReason: "user_ended",
            },
          },
          meta: {
            model: "gpt-4o",
            inputTokens: 100,
            outputTokens: 50,
            ragSources: [ragChunk("c1", "환불.md")],
            ragDiagnostics: {
              attempted: true,
              searchedKbCount: 1,
              queriesUsed: ["환불 정책"],
              resultCount: 1,
            },
            turnDebug: [
              {
                turnIndex: 1,
                llmCalls: [],
                totalDurationMs: 100,
                ragSources: [ragChunk("c1", "환불.md")],
                ragDiagnostics: {
                  attempted: true,
                  searchedKbCount: 1,
                  queriesUsed: ["환불 정책"],
                  resultCount: 1,
                },
              },
              {
                turnIndex: 2,
                llmCalls: [],
                totalDurationMs: 50,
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
        },
      });
    }

    it("shows References tab when AI node has RAG data", () => {
      render(<ResultDetail result={makeAiResult()} {...defaultProps} />);
      expect(screen.getByText("참조")).toBeDefined();
    });

    it("hides References tab for AI node with no RAG attempt", () => {
      const noRag = makeResult({
        nodeId: "ai-2",
        nodeType: "ai_agent",
        nodeCategory: "ai",
        outputData: {
          config: { mode: "single_turn", model: "gpt-4o" },
          output: { result: { response: "Hi", endReason: "out", turnCount: 1 } },
          meta: {
            model: "gpt-4o",
            inputTokens: 10,
            outputTokens: 5,
            turnDebug: [
              {
                turnIndex: 1,
                llmCalls: [],
                totalDurationMs: 50,
                ragSources: [],
                ragDiagnostics: {
                  attempted: false,
                  searchedKbCount: 0,
                  queriesUsed: [],
                  resultCount: 0,
                  skipReason: "empty_kb_list",
                },
              },
            ],
          },
        },
      });
      render(<ResultDetail result={noRag} {...defaultProps} />);
      expect(screen.queryByText("참조")).toBeNull();
    });

    it("renders turn-grouped chunks inside the References tab", () => {
      render(<ResultDetail result={makeAiResult()} {...defaultProps} />);
      fireEvent.click(screen.getByText("참조"));
      // Aggregate header + turn-1 group must be rendered.
      expect(screen.getByText(/노드 전체/)).toBeDefined();
      expect(screen.getByText("턴 1")).toBeDefined();
      // turn 2 는 attempted=false + sources=[] 라 그룹에서 제외돼야 한다.
      expect(screen.queryByText("턴 2")).toBeNull();
      expect(screen.getAllByText("환불.md").length).toBeGreaterThanOrEqual(1);
    });

    it.each([
      ["no_results", "임계값을 넘는 일치 청크가 없어요."],
      [
        "kb_unsearchable",
        "지식 저장소를 검색하지 못했어요. 재임베딩이 끝났는지와 임베딩 모델 설정을 확인해 주세요.",
      ],
      [
        "search_failed",
        "지식 저장소 검색에 실패했어요. 잠시 후 다시 실행해 주세요.",
      ],
    ])("explains why there are no chunks: %s", (skipReason, text) => {
      const diagnostics = {
        attempted: true,
        searchedKbCount: 1,
        queriesUsed: ["환불"],
        resultCount: 0,
        skipReason,
      };
      const result = makeResult({
        nodeId: "ai-3",
        nodeType: "ai_agent",
        nodeCategory: "ai",
        outputData: {
          config: { mode: "single_turn", model: "gpt-4o" },
          output: { result: { response: "Hi", endReason: "out", turnCount: 1 } },
          meta: {
            model: "gpt-4o",
            inputTokens: 10,
            outputTokens: 5,
            ragSources: [],
            ragDiagnostics: diagnostics,
            turnDebug: [
              {
                turnIndex: 1,
                llmCalls: [],
                totalDurationMs: 50,
                ragSources: [],
                ragDiagnostics: diagnostics,
              },
            ],
          },
        },
      });
      render(<ResultDetail result={result} {...defaultProps} />);
      fireEvent.click(screen.getByText("참조"));
      expect(screen.getAllByText(text).length).toBeGreaterThanOrEqual(1);
    });

    it("does NOT render the RAG section under the Output tab anymore", () => {
      render(<ResultDetail result={makeAiResult()} {...defaultProps} />);
      // Output 탭은 default 가 아니라 명시 클릭 (Preview chrome 없음 → fallback output 가능하지만 안전하게 클릭).
      fireEvent.click(screen.getByText("출력"));
      // RagReferencesSection 의 헤더 "References" 는 Output 탭에서 더 이상 보이지 않아야 한다 — 단,
      // tab 버튼 자체는 항상 노출되므로 'Queries used' 같은 본문 marker 로 검증.
      expect(screen.queryByText(/Queries used/)).toBeNull();
    });

    it("renders chip + References tab during in-flight (waiting_for_input) multi-turn", () => {
      // 진행 중 시나리오 — isWaitingConversation=true 분기. backend 가 nodeOutput.meta
      // 에 turnDebug 를 채워보내야 chip / References 탭이 동작한다 (이 테스트가
      // frontend 측 contract 검증).
      Element.prototype.scrollIntoView = vi.fn() as never;
      const ai = makeAiResult();
      const waitingResult: NodeResult = {
        ...ai,
        status: "waiting_for_input",
      };
      const conversationMessages = [
        { type: "user" as const, content: "환불 정책 알려줘", turnIndex: 1 },
        {
          type: "assistant" as const,
          content: "7일 이내 환불 가능합니다.",
          turnIndex: 1,
        },
        { type: "user" as const, content: "고마워", turnIndex: 2 },
        { type: "assistant" as const, content: "천만에요.", turnIndex: 2 },
      ];
      render(
        <ResultDetail
          result={waitingResult}
          {...defaultProps}
          isWaitingConversation
          conversationConfig={{ message: "", messages: [], turnCount: 2, maxTurns: 5 }}
          conversationMessages={conversationMessages}
        />,
      );

      // SummaryView assistant row 에 chip 노출 + References 탭 버튼 노출.
      expect(screen.getAllByTitle("참조 탭에서 보기").length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText("참조")).toBeDefined();
    });

    // 앞 노드가 범위 밖 메시지를 넘기면 뒤 노드는 그 메시지에 바로 답해서 두 노드의 답이 화면의 턴 번호를 나눠 쓴다.
    describe("다른 노드 실행의 답이 섞인 대기 화면", () => {
      const other = { isFromOtherRow: true as const };
      const user = { type: "user" as const };
      const assistant = { type: "assistant" as const };
      const conversationMessages = [
        { ...user, ...other, content: "안녕하세요", turnIndex: 1 },
        { ...assistant, ...other, content: "무엇을 도와드릴까요?", turnIndex: 1 },
        { ...user, ...other, content: "환불 정책 알려줘", turnIndex: 2 },
        { ...assistant, ...other, content: "담당자에게 연결할게요", turnIndex: 2 },
        { ...assistant, content: "7일 이내 환불 가능합니다.", turnIndex: 2 },
        { ...user, content: "고마워", turnIndex: 3 },
        { ...assistant, content: "천만에요.", turnIndex: 3 },
      ];
      const renderWaiting = (
        selectedConversationItemIndex: number | null,
        items: ConversationItem[] = conversationMessages,
      ) => {
        Element.prototype.scrollIntoView = vi.fn() as never;
        return render(
          <ResultDetail
            result={{ ...makeAiResult(), status: "waiting_for_input" }}
            {...defaultProps}
            isWaitingConversation
            conversationConfig={{ message: "", messages: [], turnCount: 2, maxTurns: 5 }}
            conversationMessages={items}
            selectedConversationItemIndex={selectedConversationItemIndex}
          />,
        );
      };

      it("검색 행과 청크 칩을 이 노드의 답에만 붙인다", () => {
        const { container } = renderWaiting(null);
        const text = container.textContent ?? "";
        expect(text.match(/KB · /g)).toHaveLength(1);
        expect(text.indexOf("KB · ")).toBeGreaterThan(
          text.indexOf("담당자에게 연결할게요"),
        );
        // 칩은 검색 행과 답에 하나씩 있다.
        expect(screen.getAllByTitle("참조 탭에서 보기")).toHaveLength(2);
      });

      it("다른 노드 실행의 답을 고르면 참조 탭과 청크 칩이 없다", () => {
        renderWaiting(3);
        expect(screen.getByText("담당자에게 연결할게요")).toBeDefined();
        expect(screen.queryByText("참조")).toBeNull();
        expect(screen.queryByTitle("참조 탭에서 보기")).toBeNull();
      });

      it("이 노드의 답을 고르면 참조 탭과 청크 칩이 있다", () => {
        // 검색 행이 답 앞에 들어가 한 칸 밀린다.
        renderWaiting(5);
        expect(screen.getByText("7일 이내 환불 가능합니다.")).toBeDefined();
        expect(screen.getByText("참조")).toBeDefined();
        expect(screen.getByTitle("참조 탭에서 보기")).toBeDefined();
      });

      it("다른 노드 실행의 답을 고르면 응답 · 요청 · LLM 사용량 탭이 없다", () => {
        renderWaiting(3);
        expect(screen.getByText("담당자에게 연결할게요")).toBeDefined();
        for (const name of ["응답", "요청", "LLM 사용량"]) {
          expect(screen.queryByRole("button", { name })).toBeNull();
        }
      });

      it("노드 수준의 LLM 호출 수에 다른 노드 실행의 호출을 세지 않는다", () => {
        const record = { requestPayload: {}, responsePayload: {} };
        // 앞 노드의 답 둘과 이 노드의 첫 답에 기록이 있다.
        renderWaiting(
          null,
          conversationMessages.map((item, at) =>
            [1, 3, 4].includes(at) ? { ...item, ...record } : item,
          ),
        );
        fireEvent.click(screen.getByRole("button", { name: "LLM 사용량" }));
        expect(
          screen.getByText("LLM 호출 수").nextElementSibling?.textContent,
        ).toBe("1");
      });
    });

    describe("폴링으로 다음 노드의 대기를 받은 화면", () => {
      afterEach(() => useExecutionStore.getState().reset());

      it("그 노드의 답에 그 노드의 호출만 보인다", () => {
        const question = { role: "user", content: "환불 정책 알려줘" };
        const answered = [question, { role: "assistant", content: "담당자에게 연결할게요" }];
        const startedAt = "2026-04-01T00:00:00Z";
        const store = useExecutionStore.getState();
        store.startExecution("exec-1");
        store.addNodeResult(
          makeResult({
            nodeId: "agent-a",
            nodeExecutionId: "row-a",
            nodeType: "ai_agent",
            nodeCategory: "ai",
            startedAt,
            // 조건 포트로 나가며 고객 메시지를 다음 노드로 넘긴 행이다.
            outputData: {
              config: {},
              output: { result: { messages: answered, turnCount: 1, endReason: "condition" } },
              status: "ended",
            },
          }),
        );
        store.setConversationMessages(
          [
            { type: "user", content: question.content, turnIndex: 1 },
            {
              type: "assistant",
              content: "담당자에게 연결할게요",
              turnIndex: 1,
              requestPayload: { from: "앞 노드" },
              responsePayload: { from: "앞 노드" },
            },
          ],
          { nodeExecutionId: "row-a", startedAt, turnCount: 1, messages: answered },
        );

        applyExecutionSnapshot({
          id: "exec-1",
          status: "waiting_for_input",
          startedAt,
          nodeExecutions: [
            {
              id: "row-b",
              nodeId: "agent-b",
              node: { type: "ai_agent", label: "B" },
              status: "waiting_for_input",
              startedAt: "2026-04-01T00:01:00Z",
              outputData: {
                config: { mode: "multi_turn" },
                output: {
                  result: {
                    messages: [question, { role: "assistant", content: "7일 이내 환불 가능합니다." }],
                    turnCount: 1,
                  },
                },
                status: "waiting_for_input",
                meta: {
                  interactionType: "ai_conversation",
                  turnDebug: [
                    {
                      turnIndex: 1,
                      llmCalls: [
                        { requestPayload: { from: "이 노드" }, responsePayload: { from: "이 노드" } },
                      ],
                    },
                  ],
                },
              },
            },
          ],
        } as unknown as ExecutionData);

        const { conversationMessages, findNodeResult } = useExecutionStore.getState();
        // 두 노드의 답이 화면의 턴 번호를 나눠 쓴다.
        expect(
          conversationMessages.map((m) => [m.content, m.turnIndex, m.isFromOtherRow]),
        ).toEqual([
          ["환불 정책 알려줘", 1, true],
          ["담당자에게 연결할게요", 1, true],
          ["7일 이내 환불 가능합니다.", 1, undefined],
        ]);

        render(
          <ResultDetail
            result={findNodeResult("row-b", "agent-b")!}
            {...defaultProps}
            isWaitingConversation
            conversationMessages={conversationMessages}
            selectedConversationItemIndex={2}
          />,
        );
        fireEvent.click(screen.getByRole("button", { name: "응답" }));
        expect(screen.getByText(/"from": "이 노드"/)).toBeDefined();
        expect(screen.queryByRole("combobox")).toBeNull();
      });
    });

    // 멀티턴 + 모든 turn 에 RAG 가 있는 fixture — message-level 필터가
    // 실제로 turn 을 골라내는지 검증할 때 사용한다.
    function makeAiResultBothTurnsWithRag(): NodeResult {
      const ragChunk = (id: string, name: string) => ({
        chunkId: id,
        documentId: `d-${id}`,
        documentName: name,
        content: `preview of ${id}`,
        score: 0.85,
      });
      return makeResult({
        nodeId: "ai-1",
        nodeType: "ai_agent",
        nodeCategory: "ai",
        outputData: {
          config: { mode: "multi_turn", model: "gpt-4o" },
          output: {
            result: {
              response: "OK",
              messages: [
                { role: "user", content: "환불 정책 알려줘" },
                { role: "assistant", content: "7일 이내 환불 가능합니다." },
                { role: "user", content: "비용은?" },
                { role: "assistant", content: "월 3만원입니다." },
              ],
              turnCount: 2,
              endReason: "user_ended",
            },
          },
          meta: {
            model: "gpt-4o",
            inputTokens: 100,
            outputTokens: 50,
            ragSources: [ragChunk("c1", "환불.md"), ragChunk("c2", "요금.md")],
            ragDiagnostics: {
              attempted: true,
              searchedKbCount: 2,
              queriesUsed: ["환불 정책", "요금"],
              resultCount: 2,
            },
            turnDebug: [
              {
                turnIndex: 1,
                llmCalls: [],
                totalDurationMs: 100,
                ragSources: [ragChunk("c1", "환불.md")],
                ragDiagnostics: {
                  attempted: true,
                  searchedKbCount: 1,
                  queriesUsed: ["환불 정책"],
                  resultCount: 1,
                },
              },
              {
                turnIndex: 2,
                llmCalls: [],
                totalDurationMs: 80,
                ragSources: [ragChunk("c2", "요금.md")],
                ragDiagnostics: {
                  attempted: true,
                  searchedKbCount: 1,
                  queriesUsed: ["요금"],
                  resultCount: 1,
                },
              },
            ],
          },
        },
      });
    }

    it("filters References to selected assistant message's turn only (no Node total)", () => {
      // 두 번째 assistant 메시지(turn 2) 선택 → Turn 2 의 references 만 노출.
      // Node total 카드는 message-level 에서 숨겨진다.
      render(
        <ResultDetail
          result={makeAiResultBothTurnsWithRag()}
          {...defaultProps}
          // 🔎 rag 행이 각 턴의 assistant 앞에 삽입되므로(§9.1) 두 번째
          // assistant(turn 2)의 인덱스는 3 → 5 로 밀린다. 테스트 의도(= 두 번째
          // assistant 선택)는 그대로다.
          selectedConversationItemIndex={5}
        />,
      );
      fireEvent.click(screen.getByText("참조"));

      expect(screen.queryByText(/노드 전체/)).toBeNull();
      expect(screen.getByText("턴 2")).toBeDefined();
      expect(screen.queryByText("턴 1")).toBeNull();
      expect(screen.getByText("요금.md")).toBeDefined();
      expect(screen.queryByText("환불.md")).toBeNull();
    });

    it("폼 제출로 노드의 턴이 화면의 턴보다 많아도 고른 답의 참조를 보인다", () => {
      const base = makeAiResultBothTurnsWithRag();
      const output = base.outputData as {
        output: { result: { messages: unknown[] } };
        meta: { turnDebug: Record<string, unknown>[] };
      };
      const [first, second] = output.meta.turnDebug;
      output.output.result.messages = [
        { role: "user", content: "환불할래요" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "f1", name: "render_form", arguments: "{}" }],
        },
        {
          role: "tool",
          toolCallId: "f1",
          content: '{"ok":true,"type":"form_submitted"}',
        },
        { role: "assistant", content: "접수했어요." },
        { role: "user", content: "비용은?" },
        { role: "assistant", content: "월 3만원입니다." },
      ];
      output.meta.turnDebug = [
        { turnIndex: 1, llmCalls: [], ragSources: [] },
        { ...first, turnIndex: 2 },
        { ...second, turnIndex: 3 },
      ];
      render(
        <ResultDetail
          result={base}
          {...defaultProps}
          // user · rag · assistant · tool · assistant · user · rag · assistant
          selectedConversationItemIndex={7}
        />,
      );
      fireEvent.click(screen.getByText("참조"));

      expect(screen.getByText("턴 2")).toBeDefined();
      expect(screen.getByText("요금.md")).toBeDefined();
      expect(screen.queryByText("환불.md")).toBeNull();
    });

    it("hides References tab when a user message is selected", () => {
      // user 메시지에는 자체 references 가 없으므로 탭이 사라져야 한다.
      render(
        <ResultDetail
          result={makeAiResultBothTurnsWithRag()}
          {...defaultProps}
          selectedConversationItemIndex={0}
        />,
      );
      expect(screen.queryByText("참조")).toBeNull();
    });

    it("restores node-level cumulative view when selection is cleared", () => {
      const result = makeAiResultBothTurnsWithRag();
      const { rerender } = render(
        <ResultDetail
          result={result}
          {...defaultProps}
          // rag(turn 1) 행 삽입으로 첫 assistant 인덱스 1 → 2 (§9.1)
          selectedConversationItemIndex={2}
        />,
      );
      fireEvent.click(screen.getByText("참조"));
      expect(screen.queryByText(/노드 전체/)).toBeNull();

      rerender(
        <ResultDetail
          result={result}
          {...defaultProps}
          selectedConversationItemIndex={null}
        />,
      );
      expect(screen.getByText(/노드 전체/)).toBeDefined();
      expect(screen.getByText("턴 1")).toBeDefined();
      expect(screen.getByText("턴 2")).toBeDefined();
    });

    it("jumps to References tab when assistant message chip is clicked (completed multi-turn)", () => {
      // scrollIntoView 는 jsdom 에 없어서 mock.
      const scrollSpy = vi.fn();
      Element.prototype.scrollIntoView = scrollSpy as never;

      render(
        <ResultDetail
          result={{
            ...makeAiResult(),
            status: "completed",
          }}
          {...defaultProps}
        />,
      );

      // Preview 탭의 SummaryView assistant row 에서 chip ("📚 환불.md") 노출 확인 후 클릭.
      const chip = screen.getAllByTitle("참조 탭에서 보기")[0];
      expect(chip).toBeDefined();
      fireEvent.click(chip);

      // References 탭으로 전환되어 turn-1 그룹 헤더가 보여야 한다.
      expect(screen.getByText("턴 1")).toBeDefined();
      // 그리고 scrollIntoView 가 호출돼 자동 스크롤이 일어났어야 한다.
      expect(scrollSpy).toHaveBeenCalled();
    });

    it("앞 행에서 강조한 턴이 다른 행에 남지 않는다", () => {
      Element.prototype.scrollIntoView = vi.fn() as never;
      const row = (nodeExecutionId: string) => (
        <ResultDetail
          result={{ ...makeAiResult(), nodeExecutionId }}
          {...defaultProps}
        />
      );
      const turnOne = () => screen.getByText("턴 1").closest("li")!.className;

      const { rerender } = render(row("row-1"));
      fireEvent.click(screen.getAllByTitle("참조 탭에서 보기")[0]);
      expect(turnOne()).toContain("shadow-[");

      rerender(row("row-2"));
      fireEvent.click(screen.getByRole("button", { name: "참조" }));
      expect(turnOne()).not.toContain("shadow-[");
    });
  });

  // 반복의 다른 회차나 재시도한 행은 노드가 같고 행만 다르다.
  describe("같은 노드의 다른 행을 고를 때", () => {
    it("같은 노드의 실패한 다른 행으로 옮기면 오류 탭이 열린다", () => {
      const { rerender } = render(
        <ResultDetail
          result={makeResult({ nodeExecutionId: "row-1" })}
          {...defaultProps}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "출력" }));

      rerender(
        <ResultDetail
          result={makeResult({
            nodeExecutionId: "row-2",
            status: "failed",
            error: "Connection timeout",
          })}
          {...defaultProps}
        />,
      );
      expect(screen.getByText(/Connection timeout/)).toBeDefined();
      expect(screen.queryByText(/statusCode/)).toBeNull();
    });

    const rowWithInput = (nodeExecutionId?: string) => (
      <ResultDetail
        result={makeResult({
          nodeExecutionId,
          inputData: { url: "https://example.com" },
        })}
        {...defaultProps}
      />
    );

    it("행 ID 가 나중에 붙어도 고른 탭을 유지한다", () => {
      const { rerender } = render(rowWithInput());
      fireEvent.click(screen.getByRole("button", { name: "입력" }));

      rerender(rowWithInput("row-1"));
      expect(screen.getByText(/example\.com/)).toBeDefined();
    });

    it("행 ID 가 나중에 붙은 행에서 다른 행으로 옮기면 기본 탭이 열린다", () => {
      const { rerender } = render(rowWithInput());
      rerender(rowWithInput("row-1"));
      fireEvent.click(screen.getByRole("button", { name: "입력" }));

      rerender(rowWithInput("row-2"));
      expect(screen.queryByText(/example\.com/)).toBeNull();
      expect(screen.getByText(/statusCode/)).toBeDefined();
    });

    it("앞 행에서 고른 호출이 다른 행에 남지 않는다", () => {
      const answer = (name: string): ConversationItem => ({
        type: "assistant",
        content: name,
        turnIndex: 1,
        requestPayload: { call: name },
        responsePayload: { call: name },
      });
      const row = (nodeExecutionId: string) => (
        <ResultDetail
          result={makeResult({
            nodeExecutionId,
            nodeType: "ai_agent",
            nodeCategory: "ai",
            status: "waiting_for_input",
            outputData: null,
          })}
          {...defaultProps}
          isWaitingConversation
          conversationMessages={[
            { type: "user", content: "질문", turnIndex: 1 },
            answer("첫 호출"),
            answer("둘째 호출"),
          ]}
          selectedConversationItemIndex={2}
        />
      );
      const { rerender } = render(row("row-1"));
      fireEvent.click(screen.getByRole("button", { name: "응답" }));
      fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
      expect(screen.getByText(/"call": "둘째 호출"/)).toBeDefined();

      rerender(row("row-2"));
      fireEvent.click(screen.getByRole("button", { name: "응답" }));
      expect(screen.getByText(/"call": "첫 호출"/)).toBeDefined();
    });
  });

  // spec/conventions/conversation-thread.md §9.10 CT-S15 / CT-S16 / CT-S17
  // — 오류 종결 대화 노드의 렌더 도달성 (§9.9 Inv-8).
  //
  // 회귀 배경: 옛 게이트가 `status === 'completed'` 를 요구해, 엔진이 outputData
  // 에 대화를 그대로 실어 보냈는데도 오류 종결 노드의 미리보기 탭이 통째로
  // 사라졌다. store 보존(Inv-6)만으로는 이 증상을 막지 못한다.
  describe("오류 종결 대화 노드의 미리보기 도달성 (CT-S15/S16/S17, Inv-8)", () => {
    // 실제 store 를 채우는 시험이 있어 다음 시험에 남지 않게 비운다.
    afterEach(() => useExecutionStore.getState().reset());

    function makeFailedAgent(outputData: unknown): NodeResult {
      return makeResult({
        nodeType: "ai_agent",
        nodeCategory: "ai",
        status: "failed",
        error: "Request timed out.",
        outputData,
      });
    }

    it("CT-S15: retryable 오류 종결 — 미리보기에 대화 전체 + system_error 노출, 재시도 활성", () => {
      const fx = ctS15RetryableFailedConversation;
      render(
        <ResultDetail
          result={makeFailedAgent(fx.outputData)}
          {...defaultProps}
          conversationMessages={fx.storeMessages as never}
        />,
      );

      // 미리보기 탭 자체가 존재해야 한다 (옛 회귀: 탭 소멸).
      expect(screen.getByText("미리보기")).toBeDefined();
      // 대화 전체가 보존돼 보인다.
      expect(screen.getByText("주문 상태 확인")).toBeDefined();
      expect(screen.getByText("ORD-12345")).toBeDefined();
      // system_error 가 thread 안 마지막에 인라인 표시.
      expect(screen.getByText(/Request timed out/)).toBeDefined();
      // live store 사본이 nodeExecutionId 를 들고 있으므로 재시도 노출.
      expect(screen.getByText("다시 시도")).toBeDefined();
    });

    it("CT-S16: non-retryable 오류 종결 — 기본 탭이 미리보기, 재시도 미노출", () => {
      render(
        <ResultDetail
          result={makeFailedAgent(ctS16NonRetryableFailedConversation.outputData)}
          {...defaultProps}
        />,
      );

      // §10.6.1 예외(retryable 무관) — Error 탭으로 강제 점프하지 않는다.
      // 이것이 본 작업이 확장해 새로 얻는 동작이다.
      expect(screen.getByText("주문 상태 확인")).toBeDefined();
      expect(screen.getByText(/Invalid API key/)).toBeDefined();
      // non-retryable 은 액션 영역이 비어있다 (§9.1).
      expect(screen.queryByText("다시 시도")).toBeNull();
    });

    it("CT-S17: 새로고침 후 이력 화면 — outputData 만으로 복원, 재시도 자동 suppress", () => {
      const fx = ctS17HistoryFailedConversation;
      render(
        <ResultDetail
          result={makeFailedAgent(fx.outputData)}
          {...defaultProps}
          conversationMessages={fx.storeMessages as never}
        />,
      );

      // store 가 비어도 outputData 재구성으로 대화가 복원된다.
      expect(screen.getByText("미리보기")).toBeDefined();
      expect(screen.getByText("주문 상태 확인")).toBeDefined();
      expect(screen.getByText("ORD-12345")).toBeDefined();
      // 이 회귀의 본질은 "호출자가 넘긴 items 가 인스펙터에서 버려지는" 배선
      // 실패였다. 텍스트만 검증하면 같은 계열의 실패를 놓치므로, tool row 까지
      // 실제 배선(ResultDetail → parseHistoryMessages → ConversationInspector)을
      // 통해 복원되는지 확인한다.
      expect(screen.getByText("kb_search")).toBeDefined();
      // history 합성 system_error 는 nodeExecutionId 부재 → retry suppress (§1.2.1).
      expect(screen.queryByText("다시 시도")).toBeNull();
    });

    // 다음 노드의 첫 턴이 에러로 끝나면 store 의 대화가 그 노드의 것으로 바뀐다(CLE-EXEC-PREVIEW-STORE 「다른 노드의
    // 대화가 떠 있을 때의 에러」). 앞 노드의 대화는 저장된 노드 출력으로 그 결과 행에서 계속 보여야 한다.
    it("store 의 대화가 다음 노드의 것으로 바뀌어도 앞 노드의 결과에는 그 노드의 대화가 보인다", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeId: "first",
            nodeType: "sop_agent",
            nodeCategory: "ai",
            status: "completed",
            outputData: {
              config: { maxTurns: 20 },
              output: {
                result: {
                  messages: [
                    { role: "user", content: "주문 상태 확인" },
                    { role: "assistant", content: "주문번호를 알려주세요" },
                  ],
                  turnCount: 1,
                  endReason: "out_of_scope",
                },
              },
              port: "out_of_scope",
              status: "ended",
            },
          })}
          {...defaultProps}
          conversationMessages={[
            { type: "user", content: "환불해 주세요", turnIndex: 1 },
            {
              type: "system_error",
              content: "Request timed out.",
              turnIndex: 1,
              systemError: {
                code: "LLM_CALL_FAILED",
                message: "Request timed out.",
                retryable: true,
                nodeId: "second",
                nodeLabel: "환불",
                nodeExecutionId: "22222222-2222-4222-8222-222222222222",
              },
            },
          ]}
        />,
      );

      expect(screen.getByText("주문 상태 확인")).toBeDefined();
      expect(screen.getByText("주문번호를 알려주세요")).toBeDefined();
      expect(screen.queryByText("환불해 주세요")).toBeNull();
      expect(screen.queryByText(/Request timed out/)).toBeNull();
    });

    it.each([
      ["실패한 그 행이면 store 의 대화가", "row-2", "failed" as const, "row-2", "이번 회차 질문", {}],
      ["그 행을 이어 가는 재시도면 store 의 대화가", "row-3", "running" as const, "row-2", "이번 회차 질문", {}],
      ["같은 노드의 끝난 앞 행이면 저장된 대화가", "row-1", "failed" as const, "row-2", "앞 회차 질문", {}],
      // 다음 행의 턴을 폴링으로 받으면 앞 행의 에러 줄이 표시를 달고 남는다. 표시를 다는 경로는 바로 아래 시험이 본다.
      ["대화가 다음 행으로 넘어간 뒤의 실패한 행이면 저장된 대화가", "row-2", "failed" as const, "row-2", "앞 회차 질문", { isFromOtherRow: true as const }],
      ["대화가 넘어간 뒤 그 대화를 이어 가는 행이면 store 의 대화가", "row-3", "running" as const, "row-2", "이번 회차 질문", { isFromOtherRow: true as const }],
      ["행 ID 를 모르는 행이면 store 의 대화가", undefined, "failed" as const, "row-2", "이번 회차 질문", {}],
      // 정보 추출기는 마지막 턴 재시도를 받지 않아 에러 줄에 재시도 키가 없다.
      ["재시도 키가 없는 노드의 실패한 그 행이면 store 의 대화가", "row-2", "failed" as const, undefined, "이번 회차 질문", {}],
      ["재시도 키가 없는 노드의 끝난 앞 행이면 저장된 대화가", "row-1", "completed" as const, undefined, "앞 회차 질문", {}],
    ])("에러로 끝난 대화가 떠 있을 때 고른 행이 %s 보인다", (_label, nodeExecutionId, status, retryKey, shown, errorLine) => {
      render(
        <ResultDetail
          result={makeResult({
            nodeId: "agent",
            nodeExecutionId,
            nodeType: "ai_agent",
            nodeCategory: "ai",
            status,
            outputData: {
              config: { mode: "multi_turn", maxTurns: 20 },
              output: {
                result: {
                  messages: [
                    { role: "user", content: "앞 회차 질문" },
                    { role: "assistant", content: "앞 회차 답" },
                  ],
                  endReason: "error",
                  turnCount: 1,
                },
              },
              status: "ended",
            },
          })}
          {...defaultProps}
          conversationMessages={[
            { type: "user", content: "이번 회차 질문", turnIndex: 1 },
            {
              type: "system_error",
              content: "Request timed out.",
              turnIndex: 1,
              systemError: {
                code: "LLM_CALL_FAILED",
                message: "Request timed out.",
                retryable: true,
                nodeId: "agent",
                nodeLabel: "AI",
                nodeExecutionId: retryKey,
                rowId: "row-2",
              },
              ...errorLine,
            },
          ]}
        />,
      );
      expect(screen.getByText(shown)).toBeDefined();
      expect(screen.queryAllByText(/회차 질문/)).toHaveLength(1);
    });

    it.each([
      { next: "재시도한 행", nextNodeId: "agent" },
      { next: "다음 노드의 행", nextNodeId: "agent-2" },
    ])("$next의 턴을 폴링으로 받은 뒤 실패한 행을 고르면 그 행의 저장된 대화가 보인다", ({ nextNodeId }) => {
      const firstTurn = [
        { role: "user", content: "주문 조회" },
        { role: "assistant", content: "조회했습니다" },
      ];
      const failedOutput = {
        config: { mode: "multi_turn", maxTurns: 20 },
        output: {
          error: { code: "LLM_CALL_FAILED", message: "Request timed out." },
          result: { messages: firstTurn, endReason: "error", turnCount: 1 },
        },
        status: "ended",
      };
      const failedRow = makeResult({
        nodeId: "agent",
        nodeExecutionId: "row-1",
        nodeType: "ai_agent",
        nodeCategory: "ai",
        status: "failed",
        startedAt: "2026-04-01T00:00:00Z",
        outputData: failedOutput,
      });
      const store = useExecutionStore.getState();
      store.startExecution("exec-1");
      store.addNodeResult(failedRow);
      store.setConversationMessages(
        [
          { type: "user", content: "주문 조회", turnIndex: 1 },
          { type: "assistant", content: "조회했습니다", turnIndex: 1 },
        ],
        {
          nodeExecutionId: "row-1",
          startedAt: failedRow.startedAt,
          turnCount: 1,
          messages: firstTurn,
        },
      );
      store.addConversationMessage(
        makeSystemErrorItem({
          code: "LLM_CALL_FAILED",
          message: "Request timed out.",
          retryable: true,
          nodeId: "agent",
          nodeLabel: "AI",
          nodeExecutionId: "row-1",
          rowId: "row-1",
        }),
      );

      applyExecutionSnapshot({
        id: "exec-1",
        status: "waiting_for_input",
        startedAt: failedRow.startedAt,
        nodeExecutions: [
          {
            id: "row-2",
            nodeId: nextNodeId,
            nodeType: "ai_agent",
            status: "waiting_for_input",
            startedAt: "2026-04-01T00:01:00Z",
            outputData: {
              config: { mode: "multi_turn" },
              output: {
                result: {
                  messages: [...firstTurn, { role: "assistant", content: "다음 행의 답" }],
                  turnCount: 2,
                },
              },
              status: "waiting_for_input",
              meta: { interactionType: "ai_conversation" },
            },
          },
        ],
      } as unknown as ExecutionData);
      const { conversationMessages } = useExecutionStore.getState();
      // 화면의 대화에는 다음 행의 답이 붙었다.
      expect(conversationMessages.map((m) => m.content)).toContain("다음 행의 답");

      render(
        <ResultDetail
          result={failedRow}
          {...defaultProps}
          conversationMessages={conversationMessages}
        />,
      );

      expect(screen.getByText("조회했습니다")).toBeDefined();
      expect(screen.queryByText("다음 행의 답")).toBeNull();
    });

    it("비대화형 노드는 기존대로 오류 탭 기본 — ED-EX-13 일반 원칙 보존", () => {
      render(
        <ResultDetail
          result={makeResult({
            nodeType: "http_request",
            nodeCategory: "integration",
            status: "failed",
            error: "Connection timeout",
            outputData: null,
          })}
          {...defaultProps}
        />,
      );

      expect(screen.getByText(/Connection timeout/)).toBeDefined();
    });
  });
});

// spec/conventions/conversation-thread.md §9.10 CT-S18 (f) — **Inv-9**.
//
// 🔎 `rag` 행 · 📚 References chip · References 탭은 모두 `meta.turnDebug[].
// ragSources` 를 소비하는 **세 개의 독립 렌더 경로**다. 어긋나면 "References
// 탭엔 청크가 있는데 미리보기 행엔 없다" 는 모순을 사용자가 목격한다.
// 구현이 동일 소스 함수(`turnRefIndex` 파생)를 재사용하는지 여기서 고정한다.
describe("Inv-9 — 🔎 행 / 📚 chip / References 탭의 sources[] 동일성 (CT-S18 f)", () => {
  it("같은 turnIndex 에 대해 세 표면이 같은 문서를 보여준다", () => {
    render(
      <ResultDetail
        result={makeResult({
          nodeType: "ai_agent",
          nodeCategory: "ai",
          status: "completed",
          outputData: ctS18RagAndToolSameTurn.outputData as never,
        })}
        {...defaultProps}
      />,
    );

    // ① 🔎 rag 행 — chunk 수 + 문서명
    expect(screen.getByText(/KB · 2개 청크/)).toBeDefined();
    // ② 🔎 행 chip 과 📚 버블 하단 chip 이 **둘 다** 같은 문서명을 보여야
    // Inv-9 가 성립한다. 개수(①)나 References 탭(③)만 검증하면 RagRetrievalRow
    // 가 전혀 다른 소스를 써도 통과한다 — mutation 실측으로 확인된 갭이다.
    // 탭 클릭 **이전**에 검사해야 한다 (전환 후엔 Preview 가 unmount).
    expect(screen.getAllByTitle("참조 탭에서 보기").length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/환불\.md · 약관\.md/).length,
    ).toBeGreaterThanOrEqual(2);

    // ③ References 탭 — 같은 sources 가 turn 그룹으로
    fireEvent.click(screen.getByText("참조"));
    expect(screen.getByText("환불.md")).toBeDefined();
    expect(screen.getByText("약관.md")).toBeDefined();
  });

  it("CT-S19: turnDebug 가 없으면 🔎 행도 References 탭도 없다 (세 표면 동시 부재)", () => {
    render(
      <ResultDetail
        result={makeResult({
          nodeType: "ai_agent",
          nodeCategory: "ai",
          status: "completed",
          outputData: ctS19NoTurnDebug.outputData as never,
        })}
        {...defaultProps}
      />,
    );

    expect(screen.queryByText(/KB ·/)).toBeNull();
    expect(screen.queryByText("참조")).toBeNull();
    // 대화 자체는 정상 렌더 — 결측 내성 (§9.12)
    expect(screen.getByText("안녕")).toBeDefined();
  });
});

// CLE-T-5P1ADY — 소켓이 끊겨 버튼 · 대화 명령이 `false` 를 돌려주면(보내지 않음) ResultDetail 은
// 입력 대기를 푸는 콜백을 부르지 않는다. 연결이 돌아온 뒤 사용자가 다시 할 수 있어야 한다.
describe("ResultDetail — 명령을 보내지 못했을 때(false)", () => {
  beforeEach(() => {
    wsEmitMock.mockReset();
  });

  function renderButtons(buttons: unknown[]) {
    const onButtonClick = vi.fn();
    render(
      <ResultDetail
        result={makeResult({ status: "waiting_for_input" })}
        {...defaultProps}
        isWaitingButtons
        buttonConfig={{ buttons }}
        onButtonClick={onButtonClick}
      />,
    );
    return onButtonClick;
  }

  function renderLiveConversation() {
    Element.prototype.scrollIntoView = vi.fn() as never;
    const onConversationEnd = vi.fn();
    render(
      <ResultDetail
        result={makeResult({
          nodeId: "ai-node",
          nodeType: "ai_agent",
          nodeCategory: "ai",
          status: "waiting_for_input",
          outputData: null,
        })}
        {...defaultProps}
        isWaitingConversation
        conversationConfig={{ message: "", messages: [], turnCount: 1, maxTurns: 5 }}
        onConversationEnd={onConversationEnd}
      />,
    );
    return onConversationEnd;
  }

  const PORT_BUTTON = { id: "approve", label: "승인", type: "port" };
  const LINK_BUTTON = { id: "docs", label: "문서", type: "link", url: "https://example.com" };

  it.each([
    ["연결돼 있으면 보내고 입력 대기를 푼다", true, 1],
    ["끊겨 있으면 보내지 않고 입력 대기를 그대로 둔다", false, 0],
  ])("포트 버튼: %s", (_name, connected, calls) => {
    wsIsConnectedMock.mockReturnValue(connected);
    const onButtonClick = renderButtons([PORT_BUTTON]);

    fireEvent.click(screen.getByRole("button", { name: "승인" }));

    expect(wsEmitMock).toHaveBeenCalledTimes(calls);
    expect(onButtonClick).toHaveBeenCalledTimes(calls);
  });

  it.each([
    ["연결돼 있으면 보내고 입력 대기를 푼다", true, 1],
    ["끊겨 있으면 보내지 않고 입력 대기를 그대로 둔다", false, 0],
  ])("링크 버튼만 있을 때의 Continue: %s", (_name, connected, calls) => {
    wsIsConnectedMock.mockReturnValue(connected);
    const onButtonClick = renderButtons([LINK_BUTTON]);

    fireEvent.click(screen.getByRole("button", { name: /Continue/ }));

    expect(wsEmitMock).toHaveBeenCalledTimes(calls);
    expect(onButtonClick).toHaveBeenCalledTimes(calls);
  });

  it.each([
    ["연결돼 있으면 보내고 대화 종료를 알린다", true, 1],
    ["끊겨 있으면 보내지 않고 대화 종료를 알리지 않는다", false, 0],
  ])("대화 종료: %s", (_name, connected, calls) => {
    wsIsConnectedMock.mockReturnValue(connected);
    const onConversationEnd = renderLiveConversation();

    fireEvent.click(screen.getByTitle(/대화 종료|End conversation/));

    expect(wsEmitMock).toHaveBeenCalledTimes(calls);
    expect(onConversationEnd).toHaveBeenCalledTimes(calls);
  });

  it.each([
    ["연결돼 있으면 보내고 입력창을 비운다", true, 1, ""],
    ["끊겨 있으면 보내지 않고 입력창의 글을 남긴다", false, 0, "환불 정책 알려줘"],
  ])("메시지 전송: %s", (_name, connected, calls, expected) => {
    wsIsConnectedMock.mockReturnValue(connected);
    renderLiveConversation();

    const textbox = screen.getByRole("textbox");
    fireEvent.change(textbox, { target: { value: "환불 정책 알려줘" } });
    fireEvent.keyDown(textbox, { key: "Enter" });

    expect(wsEmitMock).toHaveBeenCalledTimes(calls);
    expect(textbox).toHaveValue(expected);
  });
});

// CLE-EXEC-RUN-DRAWER 「SOP 확인 카드 응답」 — 확정 · 취소 · 수정은 `execution.submit_form` 으로 보낸다.
// 폼 제출이라 소켓이 끊기면 REST 재개로 보낸다. 보내지 못하는 경우는 실행 ID 가 없을 때뿐이다.
describe("ResultDetail — SOP 확인 카드 응답", () => {
  beforeEach(() => {
    wsEmitMock.mockReset();
    continueExecutionMock.mockReset();
    continueExecutionMock.mockResolvedValue(undefined);
    Element.prototype.scrollIntoView = vi.fn() as never;
  });

  const SOP_CARD = {
    caseId: "case-1",
    actionId: "act-1",
    version: 2,
    procedureName: "주문 취소",
    values: [
      { name: "orderId", label: "주문 번호", value: "O-1" },
      { name: "reason", label: "취소 사유", value: "단순 변심", editable: true },
    ],
  };

  function renderSopCard(
    overrides: Partial<React.ComponentProps<typeof ResultDetail>> = {},
  ) {
    const onSopConfirmationRespond = vi.fn();
    render(
      <ResultDetail
        result={makeResult({
          nodeId: "sop-node",
          nodeType: "sop_agent",
          nodeCategory: "ai",
          status: "waiting_for_input",
          outputData: null,
        })}
        {...defaultProps}
        isWaitingConversation
        conversationConfig={{
          messages: [],
          turnCount: 1,
          maxTurns: 20,
          pendingConfirmations: [SOP_CARD],
        }}
        onSopConfirmationRespond={onSopConfirmationRespond}
        {...overrides}
      />,
    );
    return onSopConfirmationRespond;
  }

  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));

  /** 카드의 세 응답. 소켓이 연결됐을 때와 끊겼을 때를 같은 표로 본다. */
  const RESPONSES = [
    {
      name: "확정",
      respond: () => click("확정"),
      decided: { decision: "confirm" },
    },
    {
      name: "취소",
      respond: () => click("취소"),
      decided: { decision: "cancel" },
    },
    {
      name: "수정",
      respond: () => {
        click("수정");
        fireEvent.change(screen.getByRole("textbox", { name: "취소 사유" }), {
          target: { value: "배송 지연" },
        });
        click("변경 내용 보내기");
      },
      decided: { decision: "modify", changes: { reason: "배송 지연" } },
    },
  ];

  it.each(RESPONSES)(
    "$name: decision 을 실어 submit_form 을 보내고 카드를 내리는 콜백을 부른다",
    ({ respond, decided }) => {
      const onSopConfirmationRespond = renderSopCard();

      respond();

      expect(wsEmitMock).toHaveBeenCalledTimes(1);
      expect(wsEmitMock).toHaveBeenCalledWith("execution.submit_form", {
        executionId: "exec-1",
        formData: {
          caseId: "case-1",
          actionId: "act-1",
          version: 2,
          ...decided,
        },
      });
      expect(onSopConfirmationRespond).toHaveBeenCalledTimes(1);
      // 보냈다고 카드에 알려 수정 칸이 닫힌다. 이 테스트의 부모는 카드를 내리지 않으므로 카드는 남아 있다.
      expect(screen.getByRole("button", { name: "확정" })).toBeInTheDocument();
    },
  );

  it.each(RESPONSES)(
    "$name: 소켓이 끊겨 있으면 REST 재개로 보내고 카드를 내리는 콜백을 부른다",
    ({ respond, decided }) => {
      wsIsConnectedMock.mockReturnValue(false);
      const onSopConfirmationRespond = renderSopCard();

      respond();

      expect(wsEmitMock).not.toHaveBeenCalled();
      expect(continueExecutionMock).toHaveBeenCalledTimes(1);
      expect(continueExecutionMock).toHaveBeenCalledWith("exec-1", {
        caseId: "case-1",
        actionId: "act-1",
        version: 2,
        ...decided,
      });
      expect(onSopConfirmationRespond).toHaveBeenCalledTimes(1);
    },
  );

  it("실행 ID 가 없으면 카드 버튼을 잠가 눌러도 보내지 않고 카드를 그대로 둔다", () => {
    const onSopConfirmationRespond = renderSopCard({ executionId: null });

    for (const name of ["확정", "취소", "수정"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    click("확정");

    expect(wsEmitMock).not.toHaveBeenCalled();
    expect(onSopConfirmationRespond).not.toHaveBeenCalled();
  });

  it("onSopConfirmationRespond 를 넘기지 않으면 카드 버튼을 잠근다", () => {
    renderSopCard({ onSopConfirmationRespond: undefined });

    expect(screen.getByRole("button", { name: "확정" })).toBeDisabled();
  });
});

// CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과 폼이 실패했을 때」 — 보내지 못한 폼은 낸 값과 함께 그대로 둔다.
describe("ResultDetail — AI 가 띄운 render_form 폼 제출", () => {
  beforeEach(() => {
    wsEmitMock.mockReset();
    Element.prototype.scrollIntoView = vi.fn() as never;
  });

  it.each([
    ["보냈으면 폼을 내리는 콜백을 부른다", "exec-1", 1],
    ["실행 ID 가 없어 보내지 못하면 부르지 않고 입력한 값을 남긴다", null, 0],
  ])("%s", (_name, executionId, calls) => {
    const onAiRenderFormSubmit = vi.fn();
    render(
      <ResultDetail
        result={makeResult({
          nodeId: "ai-node",
          nodeType: "ai_agent",
          nodeCategory: "ai",
          status: "waiting_for_input",
          outputData: null,
        })}
        {...defaultProps}
        executionId={executionId}
        isWaitingConversation
        conversationConfig={{ messages: [], turnCount: 1, maxTurns: 5 }}
        conversationMessages={[
          {
            type: "assistant",
            content: "연락처를 알려 주세요.",
            turnIndex: 1,
            presentations: [
              {
                type: "form",
                toolCallId: "call-1",
                renderedAt: "2026-12-20T03:00:00.000Z",
                payload: { fields: [{ name: "contact", type: "text", label: "연락처" }] },
              },
            ],
          },
        ]}
        pendingFormToolCallId="call-1"
        onAiRenderFormSubmit={onAiRenderFormSubmit}
      />,
    );
    fireEvent.change(screen.getByLabelText(/연락처/), { target: { value: "010-1234" } });

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(wsEmitMock).toHaveBeenCalledTimes(calls);
    expect(onAiRenderFormSubmit).toHaveBeenCalledTimes(calls);
    expect(screen.getByLabelText(/연락처/)).toHaveValue("010-1234");
  });
});
