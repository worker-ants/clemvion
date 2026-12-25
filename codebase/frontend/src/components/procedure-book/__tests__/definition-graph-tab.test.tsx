import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent, { PointerEventsCheckLevel } from "@testing-library/user-event";
import { useEffect, type ReactNode } from "react";
import type { NodeChangeset } from "@xyflow/react";
import type { ProcedureBookCheckIssue, ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { createWrapper, DANGLING_NEXT, DANGLING_NEXT_KO, makeBook, STORED_WARNING } from "./procedure-book-fixtures";

/**
 * 「그래프」 탭(CLE-SOP-BOOK-UI-GRAPH, REQ-SOPBOOK-041~046)의 화면 동작. 캔버스(`@xyflow/react`)는 jsdom 에서
 * 크기를 재지 못하므로 노드 컴포넌트와 간선 버튼만 그리는 스텁으로 바꾼다. 실제 캔버스는 e2e 가 본다.
 */

vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "team-1" }),
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("sonner", async () =>
  (await import("./procedure-book-fixtures")).mockSonnerModule({ success: () => vi.fn(), error: () => vi.fn() }),
);

vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("./procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(await importActual<typeof import("@/lib/api/procedure-books")>(), {});
});

interface StubNode {
  id: string;
  type: string;
  data: Record<string, unknown>;
  selected?: boolean;
  position?: { x: number; y: number };
}
interface StubEdge {
  id: string;
  ariaLabel?: string;
  selected?: boolean;
  style?: { strokeDasharray?: string };
}
interface StubFlowProps {
  nodes: StubNode[];
  edges: StubEdge[];
  nodeTypes: Record<string, (props: { id: string; data: unknown; selected: boolean }) => ReactNode>;
  onNodeClick?: (event: unknown, node: StubNode) => void;
  onEdgeClick?: (event: unknown, edge: StubEdge) => void;
  onPaneClick?: () => void;
  onConnectEnd?: (event: unknown, state: unknown) => void;
  onNodesChange?: (changes: NodeChangeset) => void;
  nodesConnectable?: boolean;
  elevateEdgesOnSelect?: boolean;
  forceColorMode?: string;
  children?: ReactNode;
}

const flow = {
  fitView: vi.fn(),
  setCenter: vi.fn(),
  getZoom: () => 1,
  zoomIn: vi.fn(),
  zoomOut: vi.fn(),
  zoomTo: vi.fn(),
};
let flowProps: StubFlowProps | null = null;

vi.mock("@xyflow/react", () => ({
  ReactFlowProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  ReactFlow: (props: StubFlowProps) => {
    flowProps = props;
    return (
      <div data-testid="flow">
        <button type="button" data-testid="pane" onClick={() => props.onPaneClick?.()} />
        {props.nodes.map((node) => {
          const View = props.nodeTypes[node.type];
          return (
            <div
              key={node.id}
              className="react-flow__node"
              data-id={node.id}
              onClick={(event) => props.onNodeClick?.(event, node)}
            >
              <View id={node.id} data={node.data} selected={node.selected ?? false} />
            </div>
          );
        })}
        {props.edges.map((edge) => (
          <button
            key={edge.id}
            type="button"
            data-testid={`edge-${edge.id}`}
            aria-label={edge.ariaLabel}
            data-selected={edge.selected ? "true" : "false"}
            onClick={(event) => props.onEdgeClick?.(event, edge)}
          />
        ))}
        {props.children}
      </div>
    );
  },
  Panel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Handle: () => null,
  Position: { Left: "left", Right: "right", Top: "top", Bottom: "bottom" },
  MarkerType: { ArrowClosed: "arrowclosed" },
  useReactFlow: () => flow,
  useViewportStore: (selector: (state: { transform: number[] }) => unknown) => selector({ transform: [0, 0, 1] }),
}));

// 툴바는 실제 것을 그린다. 메뉴가 막아 화면에서 누르기 어려운 호출을 확인하려고 받은 값만 남긴다.
let toolbarProps: DefinitionGraphToolbarProps | null = null;
vi.mock("../definition-graph-toolbar", async (importActual) => {
  const { DefinitionGraphToolbar } = await importActual<typeof import("../definition-graph-toolbar")>();
  return {
    DefinitionGraphToolbar: (props: DefinitionGraphToolbarProps) => {
      toolbarProps = props;
      return <DefinitionGraphToolbar {...props} />;
    },
  };
});

import { DefinitionGraphTab } from "../definition-graph-tab";
import type { DefinitionGraphToolbarProps } from "../definition-graph-toolbar";
import { useDefinitionEditor } from "../use-definition-editor";

const definition: ProcedureBookDefinition = {
  formatVersion: 1,
  ontology: {
    classes: [
      { id: "order", label: "주문" },
      { id: "refundOrder", label: "환불 주문", parent: "order" },
    ],
    instances: [{ id: "vip", classId: "order", label: "VIP" }],
    relations: [{ name: "hasItem" }, { name: "linked" }],
    edges: [{ from: "order", name: "hasItem", to: "refund" }],
  },
  procedures: [
    { id: "base", label: "기본", next: ["start"] },
    { id: "start", label: "시작", entry: true, next: ["refund", "lost"] },
    { id: "refund", label: "환불", extends: "base", action: { toolId: "refund.create", type: "create" } },
    { id: "exchange", label: "교환", entry: true },
  ],
  tools: [{ id: "refund.create", type: "create", binding: { service: "cafe24" } }],
  guides: [],
};

const book = makeBook({ draft: { revision: 7, definition } });
const onSaved = vi.fn();
let current: ProcedureBookDefinition = definition;
let editorActions: ReturnType<typeof useDefinitionEditor>["actions"] | null = null;

function Harness({
  editable = true,
  issues = [],
  onOpenInTab,
  initial = definition,
}: {
  editable?: boolean;
  issues?: ProcedureBookCheckIssue[];
  onOpenInTab?: (kind: string, target: string) => void;
  initial?: ProcedureBookDefinition;
}) {
  const editor = useDefinitionEditor({
    book: initial === definition ? book : makeBook({ draft: { revision: 7, definition: initial } }),
    onSaved,
  });
  const shown = editor.definition ?? initial;
  useEffect(() => {
    current = shown;
    editorActions = editor.actions;
  }, [shown, editor.actions]);
  return (
    <DefinitionGraphTab
      definition={shown}
      issues={issues}
      actions={editable ? editor.actions : undefined}
      formKey={editor.generation}
      onOpenInTab={onOpenInTab}
    />
  );
}

function renderTab(props: Parameters<typeof Harness>[0] = {}) {
  return render(<Harness {...props} />, { wrapper: createWrapper() });
}

function node(key: string): HTMLElement {
  return screen.getByTestId(`graph-node-${key}`);
}

function clickNode(key: string) {
  fireEvent.click(node(key));
}

/** 그래프에서 키를 누른다. 기본 동작을 막았으면 `false` 다. */
function pressOnGraph(key: string): boolean {
  return fireEvent.keyDown(screen.getByRole("region", { name: "절차 그래프" }), { key });
}

function panel(): HTMLElement {
  return screen.getByTestId("graph-panel");
}

function procedures(): Record<string, unknown>[] {
  return current.procedures as Record<string, unknown>[];
}

beforeEach(() => {
  useLocaleStore.setState({ locale: "ko" });
  flowProps = null;
  current = definition;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("그래프 탭 — 그리기(REQ-SOPBOOK-041)", () => {
  it("절차 · 클래스 · 인스턴스와 정의에 없는 ID 를 노드로 그린다", () => {
    renderTab();
    for (const key of ["class:0", "class:1", "instance:0", "procedure:0", "procedure:3", "missing:lost"]) {
      expect(node(key)).toBeTruthy();
    }
    expect(node("missing:lost").dataset.kind).toBe("missing");
    expect(within(node("procedure:1")).getByText("진입")).toBeTruthy();
  });

  it("다섯 간선과 물려받은 다음 절차를 그린다", () => {
    renderTab();
    for (const key of ["next:0:0", "next:1:0", "next:1:1", "extends:2", "parent:1", "relation:0", "inherited:2:0"]) {
      expect(screen.getByTestId(`edge-${key}`)).toBeTruthy();
    }
    expect(screen.getByTestId("edge-inherited:2:0").getAttribute("aria-label")).toBe(
      "물려받은 다음 절차 refund → start",
    );
    expect(within(screen.getByTestId("graph-legend")).getByText("업무 거절 이동")).toBeTruthy();
  });

  it("검증 항목이 있는 노드에 개수를 보이고 고르면 옆 패널에 항목을 보인다", () => {
    renderTab({
      issues: [
        { severity: "error", code: "unknown-procedure", kind: "procedure", target: "start", path: "next[1]", message: "lost 가 없어요" },
      ],
    });
    expect(within(node("procedure:1")).getByTestId("graph-node-issues")).toBeTruthy();
    clickNode("procedure:1");
    expect(within(screen.getByTestId("graph-panel-issues")).getByText("lost 가 없어요")).toBeTruthy();
  });
});

describe("그래프 탭 — 검증 문구의 언어(CLE-UI-I18N-BACKEND 규칙 5)", () => {
  it("노드 도움말과 옆 패널에 화면 언어에 맞는 문장을 보인다", () => {
    const issue = { ...DANGLING_NEXT, target: "start" };
    const stored = { ...STORED_WARNING, target: "start" };
    renderTab({ issues: [issue, stored] });
    clickNode("procedure:1");
    expect(node("procedure:1").title).toBe(`${DANGLING_NEXT_KO}\n${stored.message}`);
    expect(within(screen.getByTestId("graph-panel-issues")).getByText(DANGLING_NEXT_KO)).toBeTruthy();
    expect(within(screen.getByTestId("graph-panel-issues")).getByText(stored.message)).toBeTruthy();

    act(() => useLocaleStore.setState({ locale: "en" }));
    expect(node("procedure:1").title).toBe(`${issue.message}\n${stored.message}`);
    expect(within(screen.getByTestId("graph-panel-issues")).getByText(issue.message)).toBeTruthy();
    expect(within(screen.getByTestId("graph-panel-issues")).getByText(stored.message)).toBeTruthy();
  });
});

describe("그래프 탭 — 고르기와 옆 패널 · 중심 보기(REQ-SOPBOOK-042 · 043)", () => {
  it("고른 노드와 이웃만 또렷하고 나머지는 흐리게 그린다", () => {
    renderTab();
    clickNode("procedure:3");
    const nodes = flowProps!.nodes;
    expect(nodes.find((n) => n.id === "procedure:3")!.selected).toBe(true);
    expect(nodes.find((n) => n.id === "procedure:0")!.data.dimmed).toBe(true);
  });

  it("절차를 고르면 요약(상속 사슬 · 물려받은 다음 절차)과 같은 폼을 보이고 폼에서 고친 값이 그래프에 바로 보인다", () => {
    renderTab();
    clickNode("procedure:2");
    const side = panel();
    expect(within(side).getByText("base 에 적은 목록")).toBeTruthy();
    const form = within(side).getByTestId("graph-panel-form");
    const label = form.querySelector<HTMLElement>('[data-field-path="label"]');
    expect(label).toBeTruthy();
    act(() => {
      fireEvent.change(within(label!).getByRole("textbox"), { target: { value: "환불 처리" } });
    });
    expect(procedures()[2].label).toBe("환불 처리");
    expect(within(node("procedure:2")).getByText("환불 처리")).toBeTruthy();
  });

  it("없는 항목을 고르면 그 ID 를 가리키는 필드를 보인다", () => {
    renderTab();
    clickNode("missing:lost");
    expect(within(screen.getByTestId("graph-panel-referrers")).getByText(/start/)).toBeTruthy();
    expect(within(panel()).queryByRole("button", { name: "노드 지우기" })).toBeNull();
  });

  it("「탭에서 열기」는 그 항목의 종류와 ID 를 넘긴다", () => {
    const onOpenInTab = vi.fn();
    renderTab({ onOpenInTab });
    clickNode("class:1");
    fireEvent.click(within(panel()).getByRole("button", { name: "탭에서 열기" }));
    expect(onOpenInTab).toHaveBeenCalledWith("class", "refundOrder");
  });

  it("빈 곳을 누르면 고른 것을 푼다", () => {
    renderTab();
    clickNode("procedure:0");
    fireEvent.click(screen.getByTestId("pane"));
    expect(within(panel()).getByText("노드나 간선을 고르면 요약과 폼을 보여요")).toBeTruthy();
  });

  it("검색 결과를 고르면 그 노드를 고르고 화면 가운데로 옮긴다", () => {
    renderTab();
    fireEvent.change(screen.getByRole("textbox", { name: "ID 나 이름으로 노드 찾기" }), {
      target: { value: "교환" },
    });
    fireEvent.click(screen.getByRole("option", { name: /exchange/ }).querySelector("button")!);
    expect(flowProps!.nodes.find((n) => n.id === "procedure:3")!.selected).toBe(true);
    expect(flow.setCenter).toHaveBeenCalled();
  });

  it("중심 · 단계 보기는 고른 노드에서 단계 수 안의 노드만 그린다", () => {
    renderTab();
    clickNode("procedure:3");
    const view = screen.getByRole("combobox", { name: "보기" });
    fireEvent.change(view, { target: { value: "center" } });
    expect(flowProps!.nodes.map((n) => n.id)).toEqual(["procedure:3"]);
    clickNode("procedure:3");
    fireEvent.change(view, { target: { value: "all" } });
    expect(flowProps!.nodes.length).toBeGreaterThan(1);
  });

  it("보기나 단계를 바꾸고 「다시 배치」를 누르면 화면에 맞춘다", () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
      run(0);
      return 0;
    });
    renderTab();
    clickNode("procedure:1");
    flow.fitView.mockClear();
    fireEvent.change(screen.getByRole("combobox", { name: "보기" }), { target: { value: "center" } });
    expect(flow.fitView).toHaveBeenCalledTimes(1);
    const shown = flowProps!.nodes.length;
    fireEvent.change(screen.getByRole("combobox", { name: "단계 수" }), { target: { value: "2" } });
    expect(flow.fitView).toHaveBeenCalledTimes(2);
    expect(flowProps!.nodes.length).toBeGreaterThan(shown);
    fireEvent.click(screen.getByRole("button", { name: "다시 배치" }));
    expect(flow.fitView).toHaveBeenCalledTimes(3);
  });
});

describe("그래프 탭 — 잇기 · 지우기(REQ-SOPBOOK-044 · 045 · 046)", () => {
  function connect(from: string, to: string) {
    act(() => {
      flowProps!.onConnectEnd!(
        { clientX: 10, clientY: 10 },
        { fromNode: { id: from }, toNode: { id: to } },
      );
    });
    return screen.getByTestId("graph-connect-menu");
  }

  it("절차에서 절차로 이으면 종류를 고르는 메뉴를 열고 「다음 절차」를 고르면 next 에 더한다", () => {
    renderTab();
    const menu = connect("procedure:3", "procedure:0");
    for (const label of ["다음 절차", "상속", "업무 거절 이동"]) {
      expect(within(menu).getByRole("menuitem", { name: new RegExp(label) })).toBeTruthy();
    }
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^다음 절차/ }));
    expect(procedures()[3].next).toEqual(["base"]);
    expect(screen.getByTestId("edge-next:3:0")).toBeTruthy();
  });

  it("이미 있는 값은 고를 수 없고 물려받은 목록을 바꾸는 경우 안내한다", () => {
    renderTab();
    const menu = connect("procedure:2", "procedure:1");
    expect(within(menu).getByText(/물려받은 목록은 더 이상 쓰지 않아요/)).toBeTruthy();
    expect((within(menu).getByRole("menuitem", { name: /^상속/ }) as HTMLButtonElement).disabled).toBe(false);
    cleanup();
    renderTab();
    const again = connect("procedure:0", "procedure:1");
    expect((within(again).getByRole("menuitem", { name: /^다음 절차/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("관계 간선을 고르면 개념 체계에 간선을 더한다", () => {
    renderTab();
    const menu = connect("instance:0", "procedure:3");
    fireEvent.click(within(menu).getByRole("menuitem", { name: /linked/ }));
    const edges = (current.ontology as { edges: unknown[] }).edges;
    expect(edges).toContainEqual({ from: "vip", name: "linked", to: "exchange" });
  });

  it("같은 노드나 없는 항목으로 이으면 메뉴를 열지 않는다", () => {
    renderTab();
    act(() => flowProps!.onConnectEnd!({ clientX: 1, clientY: 1 }, { fromNode: { id: "procedure:0" }, toNode: { id: "procedure:0" } }));
    act(() => flowProps!.onConnectEnd!({ clientX: 1, clientY: 1 }, { fromNode: { id: "procedure:0" }, toNode: { id: "missing:lost" } }));
    expect(screen.queryByTestId("graph-connect-menu")).toBeNull();
  });

  it("간선을 고르고 「간선 지우기」를 누르면 묻지 않고 그 값을 지운다", () => {
    renderTab();
    fireEvent.click(screen.getByTestId("edge-next:1:1"));
    fireEvent.click(within(panel()).getByRole("button", { name: "간선 지우기" }));
    expect(procedures()[1].next).toEqual(["refund"]);
    expect(screen.queryByTestId("edge-next:1:1")).toBeNull();
    expect(screen.queryByTestId("graph-node-missing:lost")).toBeNull();
  });

  it("Delete 키로 고른 간선을 지운다", () => {
    renderTab();
    fireEvent.click(screen.getByTestId("edge-extends:2"));
    expect(pressOnGraph("Delete")).toBe(false);
    expect(procedures()[2].extends).toBeUndefined();
  });

  it("물려받은 간선을 고르고 누른 Delete · Backspace 의 기본 동작은 막지 않는다", () => {
    renderTab();
    fireEvent.click(screen.getByTestId("edge-inherited:2:0"));
    expect(pressOnGraph("Delete")).toBe(true);
    expect(pressOnGraph("Backspace")).toBe(true);
  });

  it("물려받은 간선은 지울 수 없고 목록을 적은 조상을 안내한다", () => {
    renderTab();
    fireEvent.click(screen.getByTestId("edge-inherited:2:0"));
    const side = panel();
    expect(within(side).queryByRole("button", { name: "간선 지우기" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("region", { name: "절차 그래프" }), { key: "Delete" });
    expect(procedures()[0].next).toEqual(["start"]);
    fireEvent.click(within(side).getByRole("button", { name: "base 고르기" }));
    expect(flowProps!.nodes.find((n) => n.id === "procedure:0")!.selected).toBe(true);
  });

  it("노드를 지우면 가리키는 필드 수를 알리고 확인한 뒤 지운다", () => {
    renderTab();
    clickNode("procedure:0");
    fireEvent.keyDown(screen.getByRole("region", { name: "절차 그래프" }), { key: "Delete" });
    expect(screen.getByText("노드를 지울까요?")).toBeTruthy();
    expect(screen.getByText(/필드 1개는 그대로 남고/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("confirm-modal-confirm-btn"));
    expect(procedures().map((p) => p.id)).toEqual(["start", "refund", "exchange"]);
    // 남은 extends: base 는 없는 항목으로 그린다.
    expect(node("missing:base")).toBeTruthy();
  });

  it("Delete 키로 없는 항목이나 물려받은 간선은 지우지 못한다", () => {
    renderTab();
    clickNode("missing:lost");
    fireEvent.keyDown(screen.getByTestId("flow"), { key: "Delete" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByTestId("edge-inherited:2:0"));
    fireEvent.keyDown(screen.getByTestId("flow"), { key: "Delete" });
    expect(current).toBe(definition);
    expect(screen.getByTestId("edge-inherited:2:0").dataset.selected).toBe("true");
  });

  it("옆 패널의 입력 칸에서 누른 Delete 는 노드를 지우지 않는다", () => {
    renderTab();
    clickNode("procedure:3");
    const input = within(screen.getByTestId("graph-panel-form")).getAllByRole("textbox")[0];
    fireEvent.keyDown(input, { key: "Delete" });
    expect(screen.queryByText("노드를 지울까요?")).toBeNull();
  });
});

describe("그래프 탭 — 노드 더하기(REQ-SOPBOOK-046)", () => {
  it("절차를 더하면 그 노드를 고르고 옆 패널에 폼을 연다", async () => {
    const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
    renderTab();
    await user.click(screen.getByRole("button", { name: "노드 더하기" }));
    await user.click(await screen.findByRole("menuitem", { name: "절차" }));
    expect(procedures()).toHaveLength(5);
    const added = procedures()[4].id as string;
    expect(flowProps!.nodes.find((n) => n.id === "procedure:4")!.selected).toBe(true);
    expect(within(panel()).getAllByText(added).length).toBeGreaterThan(0);
    expect(within(panel()).getByTestId("graph-panel-form")).toBeTruthy();
  });

  it("클래스가 없으면 인스턴스를 더할 수 없다", async () => {
    const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
    renderTab({ initial: { formatVersion: 1, procedures: [{ id: "only" }] } });
    await user.click(screen.getByRole("button", { name: "노드 더하기" }));
    const item = await screen.findByRole("menuitem", { name: /인스턴스/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
  });

  it("인스턴스를 더하지 못했으면 나중에 폼에서 더한 인스턴스를 고르지 않는다", () => {
    renderTab({ initial: { formatVersion: 1, procedures: [{ id: "only" }] } });
    act(() => toolbarProps!.onAdd!("instance"));
    expect(flowProps!.nodes.map((n) => n.id)).toEqual(["procedure:0"]);
    act(() =>
      editorActions!.update((now) => ({
        ...now,
        ontology: { classes: [{ id: "order" }], instances: [{ id: "vip", classId: "order" }] },
      })),
    );
    expect(flowProps!.nodes.map((n) => n.id)).toContain("instance:0");
    expect(flowProps!.nodes.filter((n) => n.selected)).toEqual([]);
  });
});

describe("그래프 탭 — 읽기 전용(뷰어 · 옛 버전)", () => {
  it("고치는 버튼과 폼 없이 읽기 전용 칸을 보이고 잇기를 막는다", () => {
    renderTab({ editable: false });
    expect(screen.queryByRole("button", { name: "노드 더하기" })).toBeNull();
    expect(flowProps!.nodesConnectable).toBe(false);
    clickNode("procedure:2");
    const side = panel();
    expect(within(side).getByText(/읽기 전용/)).toBeTruthy();
    expect(within(side).queryByRole("button", { name: "노드 지우기" })).toBeNull();
    expect(within(side).queryAllByRole("textbox")).toHaveLength(0);
    expect(pressOnGraph("Delete")).toBe(true);
    expect(screen.queryByText("노드를 지울까요?")).toBeNull();
    fireEvent.click(screen.getByTestId("edge-extends:2"));
    expect(pressOnGraph("Backspace")).toBe(true);
    act(() => flowProps!.onConnectEnd!({ clientX: 1, clientY: 1 }, { fromNode: { id: "procedure:3" }, toNode: { id: "procedure:0" } }));
    expect(screen.queryByTestId("graph-connect-menu")).toBeNull();
  });
});

describe("그래프 탭 — 폼에서 고칠 때 다시 그리는 범위", () => {
  // React Flow 는 객체가 같은 노드 · 간선과 같은 클릭 핸들러면 그 노드를 다시 그리지 않는다.
  function typeIn(path: string, value: string) {
    const field = within(panel()).getByTestId("graph-panel-form").querySelector<HTMLElement>(`[data-field-path="${path}"]`);
    expect(field).toBeTruthy();
    act(() => {
      fireEvent.change(within(field!).getByRole("textbox"), { target: { value } });
    });
  }

  it("그래프에 보이지 않는 칸을 고치면 노드 · 간선 목록과 클릭 핸들러가 그대로다", () => {
    renderTab();
    clickNode("procedure:2");
    const { nodes, edges, onNodeClick, onEdgeClick, onPaneClick } = flowProps!;
    typeIn("semanticCondition", "환불을 원할 때");
    expect(procedures()[2].semanticCondition).toBe("환불을 원할 때");
    expect(flowProps!.nodes).toBe(nodes);
    expect(flowProps!.edges).toBe(edges);
    expect(flowProps!.onNodeClick).toBe(onNodeClick);
    expect(flowProps!.onEdgeClick).toBe(onEdgeClick);
    expect(flowProps!.onPaneClick).toBe(onPaneClick);
  });

  it("선택한 간선을 노드 위로 올리지 않고 앱 테마와 관계없이 라이트로 그린다", () => {
    renderTab();
    expect(flowProps!.elevateEdgesOnSelect).toBe(false);
    expect(flowProps!.forceColorMode).toBe("light");
  });

  it("노드를 끌면 그 노드만 옮기고 다른 종류의 변경은 받지 않는다", async () => {
    const { NodeChangeset } = await vi.importActual<typeof import("@xyflow/react")>("@xyflow/react");
    renderTab();
    const before = new Map(flowProps!.nodes.map((n) => [n.id, n.position]));
    act(() =>
      flowProps!.onNodesChange!(
        new NodeChangeset([
          { type: "select", id: "procedure:1", selected: true },
          { type: "position", id: "procedure:2", position: { x: 11, y: 22 }, dragging: true },
          { type: "position", id: "procedure:2", dragging: false },
        ]),
      ),
    );
    const nodes = flowProps!.nodes;
    expect(nodes.find((n) => n.id === "procedure:2")!.position).toEqual({ x: 11, y: 22 });
    expect(nodes.filter((n) => n.position !== before.get(n.id)).map((n) => n.id)).toEqual(["procedure:2"]);
    expect(nodes.filter((n) => n.selected)).toEqual([]);
  });

  it("이름을 고치면 그 노드만 새 객체이고 간선 목록은 그대로다", () => {
    renderTab();
    clickNode("procedure:2");
    const before = new Map(flowProps!.nodes.map((n) => [n.id, n]));
    const edges = flowProps!.edges;
    typeIn("label", "환불 처리");
    expect(flowProps!.nodes.filter((n) => n !== before.get(n.id)).map((n) => n.id)).toEqual(["procedure:2"]);
    expect(flowProps!.edges).toBe(edges);
  });
});
