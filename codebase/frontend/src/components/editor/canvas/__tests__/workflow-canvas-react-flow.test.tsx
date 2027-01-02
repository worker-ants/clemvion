import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getViewportForBounds, type Edge, type Node } from "@xyflow/react";

/**
 * `@xyflow/react` 를 목으로 바꾸지 않고 캔버스와 편집기 스토어를 함께 돌린다. 다른 캔버스 테스트는 라이브러리를
 * 목으로 바꾸므로 메이저 버전을 올릴 때 변경 묶음의 모양이나 기본값이 달라져도 통과한다. jsdom 에는 레이아웃이
 * 없어서 노드 크기와 ResizeObserver 만 흉내 낸다.
 */

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/lib/api/workflows", () => ({ workflowsApi: {} }));
vi.mock("@/lib/api/model-configs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/model-configs")>()),
  modelConfigsApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock("../integration-list-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../integration-list-context")>()),
  useCanvasIntegrationList: () => ({ data: undefined, isLoading: false }),
}));

import { useEditorStore } from "@/lib/stores/editor-store";
import { useExecutionStore } from "@/lib/stores/execution-store";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useNodeDefinitionsStore } from "@/lib/stores/node-definitions-store";
import type { NodeDefinition } from "@/lib/node-definitions/types";
import { FIT_VIEW_OPTIONS } from "../zoom-controls";
import { WorkflowCanvas } from "../workflow-canvas";

const NODE_WIDTH = 200;
const NODE_HEIGHT = 80;

/** 엣지는 양쪽 노드에 핸들이 있어야 그려진다. */
const definition = (type: string): NodeDefinition => ({
  type,
  category: "logic",
  label: type,
  description: "",
  icon: "Box",
  color: "#000",
  inputs: [{ id: "in", label: "Input", type: "data" }],
  outputs: [{ id: "out", label: "Output", type: "data" }],
  defaultConfig: {},
  configSchema: {},
});

class ResizeObserverStub {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    queueMicrotask(() =>
      this.callback(
        [{ target } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      ),
    );
  }
  unobserve() {}
  disconnect() {}
}

const node = (id: string, type: string, x: number, selected = false): Node => ({
  id,
  type: "custom",
  position: { x, y: 0 },
  selected,
  data: { type, label: id, config: {} },
});
const edge = (source: string, target: string, selected = false): Edge => ({
  id: `${source}-${target}`,
  source,
  target,
  type: "custom",
  selected,
});

/** jsdom 에는 `elementFromPoint` 가 없다. React Flow 는 이것으로 놓은 자리의 핸들을 찾는다. */
let elementUnderPointer: Element | null = null;

const store = () => useEditorStore.getState();
const nodeById = (id: string) => store().nodes.find((n) => n.id === id);
const selectedIds = () => store().nodes.filter((n) => n.selected).map((n) => n.id);
const nodeEl = (id: string) =>
  document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;

/** 캔버스를 그리고 노드 크기를 잰 뒤 `isDirty` 를 내린다. */
async function renderCanvas(nodes: Node[], edges: Edge[] = []) {
  useEditorStore.setState({
    workflowId: "wf-1",
    isDirty: false,
    nodes,
    edges,
    undoStack: [],
    redoStack: [],
    selectedNodeId: null,
    pendingContainerDelete: null,
  });
  await act(async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <WorkflowCanvas />
      </QueryClientProvider>,
    );
    // onInit 은 타이머로 불린다.
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  // onInit 의 화면 맞춤은 그다음 프레임에 끝난다. act 안에서는 상태 갱신이 미뤄지므로 나누어 기다린다.
  await act(async () => {
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(store().nodes.every((n) => n.measured?.width === NODE_WIDTH)).toBe(true);
  act(() => useEditorStore.setState({ isDirty: false }));
}

/** d3-drag 는 이벤트의 `view` 에 이동 리스너를 단다. jsdom 은 생성자로 `view` 를 받지 않아서 직접 넣는다. */
function fireMouse(type: "mousedown" | "mousemove" | "mouseup", target: Element | Window, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
  Object.defineProperty(event, "view", { value: window });
  act(() => {
    target.dispatchEvent(event);
  });
}

async function pressDelete() {
  await act(async () => {
    fireEvent.keyDown(document, { key: "Delete", code: "Delete" });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  fireEvent.keyUp(document, { key: "Delete", code: "Delete" });
}

const pane = () => document.querySelector<HTMLElement>(".react-flow__pane")!;
const edgeEl = (id: string) =>
  document.querySelector<SVGGElement>(`.react-flow__edge[data-id="${id}"]`)!;
const nodeSearchInput = () => screen.queryByPlaceholderText("Search nodes...");

/**
 * `from` 을 끌어 `over` 위에 놓는다. 브라우저는 누른 곳과 놓은 곳의 공통 조상에 click 을 이어서 보내는데 jsdom 은
 * 보내지 않으므로 직접 보낸다. 노드와 핸들은 모두 pane 안에 있어서 공통 조상은 pane 이다.
 */
function dragAndDrop(from: Element, over: Element) {
  elementUnderPointer = over;
  fireMouse("mousedown", from, 100, 100);
  fireMouse("mousemove", over, 250, 300);
  fireMouse("mousemove", over, 400, 500);
  fireMouse("mouseup", over, 400, 500);
  fireEvent.click(pane(), { clientX: 400, clientY: 500 });
}

describe("WorkflowCanvas — 실제 React Flow 와 편집기 스토어", () => {
  beforeAll(() => {
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    vi.stubGlobal(
      "DOMMatrixReadOnly",
      class {
        m22 = 1;
      },
    );
    document.elementFromPoint = () => elementUnderPointer;
    // 끄는 자리가 캔버스 가장자리면 화면이 저절로 움직이므로 캔버스를 넉넉한 크기로 둔다.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 600 }),
    );
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(NODE_WIDTH);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(NODE_HEIGHT);
  });
  afterAll(() => {
    Reflect.deleteProperty(document, "elementFromPoint");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    elementUnderPointer = null;
    useLocaleStore.setState({ locale: "en" });
    useExecutionStore.getState().reset();
    useNodeDefinitionsStore.setState({
      status: "ready",
      error: null,
      order: ["code", "manual_trigger", "loop"],
      definitions: {
        code: definition("code"),
        manual_trigger: definition("manual_trigger"),
        loop: {
          ...definition("loop"),
          isContainer: true,
          outputs: [{ id: "body", label: "Body", type: "data" }],
        },
      },
    });
  });
  afterEach(cleanup);

  it("잰 크기를 노드에 적는다", async () => {
    await renderCanvas([node("a", "code", 0), node("b", "code", 300)]);

    expect(nodeById("a")?.measured).toEqual({ width: NODE_WIDTH, height: NODE_HEIGHT });
    expect(store().undoStack).toHaveLength(0);
  });

  it("노드를 누르면 그 노드만 선택하고 설정 대상으로 삼는다", async () => {
    await renderCanvas([node("a", "code", 0, true), node("b", "code", 300)]);

    fireEvent.click(nodeEl("b"));

    expect(selectedIds()).toEqual(["b"]);
    expect(store().selectedNodeId).toBe("b");
  });

  it("노드를 끌면 위치가 바뀌고 저장하지 않은 상태가 된다", async () => {
    await renderCanvas([node("a", "code", 0), node("b", "code", 300)]);
    fireMouse("mousedown", nodeEl("a"), 100, 100);
    fireMouse("mousemove", window, 130, 120);
    fireMouse("mousemove", window, 160, 140);
    expect(nodeById("a")?.dragging).toBe(true);
    fireMouse("mouseup", window, 160, 140);

    const moved = nodeById("a")!;
    expect(moved.dragging).toBe(false);
    expect(moved.position.x).toBeGreaterThan(0);
    // 끈 거리는 배율로 나눈 값이라 가로 세로 비율만 본다.
    expect(moved.position.x / moved.position.y).toBeCloseTo(60 / 40, 5);
    expect(nodeById("b")?.position).toEqual({ x: 300, y: 0 });
    expect(store().isDirty).toBe(true);
  });

  it("출력 포트에서 끌어 빈 캔버스에 놓으면 노드 검색 창이 열린 채로 남는다", async () => {
    await renderCanvas([node("a", "code", 0), node("b", "code", 300)]);

    dragAndDrop(nodeEl("a").querySelector(".react-flow__handle.source")!, pane());

    expect(nodeSearchInput()).toBeInTheDocument();

    // 창을 연 끌기에 딸린 click 하나만 넘긴다. 그다음 클릭은 평소처럼 창을 닫는다.
    fireEvent.pointerDown(pane());
    fireEvent.click(pane());
    expect(nodeSearchInput()).not.toBeInTheDocument();
  });

  it("끌기 뒤에 click 이 오지 않아도 다음 클릭은 노드 검색 창을 닫는다", async () => {
    await renderCanvas([node("a", "code", 0), node("b", "code", 300)]);
    elementUnderPointer = pane();
    fireMouse("mousedown", nodeEl("a").querySelector(".react-flow__handle.source")!, 100, 100);
    fireMouse("mousemove", pane(), 400, 500);
    fireMouse("mouseup", pane(), 400, 500);
    expect(nodeSearchInput()).toBeInTheDocument();

    fireEvent.pointerDown(pane());
    fireEvent.click(pane());

    expect(nodeSearchInput()).not.toBeInTheDocument();
  });

  it("출력 포트에서 끌어 다른 노드의 몸통에 놓으면 노드 검색 창을 열지 않는다", async () => {
    await renderCanvas([node("a", "code", 0), node("b", "code", 300)]);

    dragAndDrop(nodeEl("a").querySelector(".react-flow__handle.source")!, nodeEl("b"));

    expect(nodeSearchInput()).not.toBeInTheDocument();
    expect(store().edges).toEqual([]);
  });

  it.each(["source", "target"])(
    "이어진 연결선의 %s 끝을 빈 캔버스에 놓으면 연결선만 지우고 노드 검색 창은 열지 않는다",
    async (end) => {
      await renderCanvas([node("a", "code", 0), node("b", "code", 300)], [edge("a", "b")]);

      dragAndDrop(edgeEl("a-b").querySelector(`.react-flow__edgeupdater-${end}`)!, pane());

      expect(store().edges).toEqual([]);
      expect(store().undoStack).toHaveLength(1);
      expect(nodeSearchInput()).not.toBeInTheDocument();
    },
  );

  it.each(["source", "target"])(
    "이어진 연결선의 %s 끝을 노드의 몸통에 놓으면 연결선을 그대로 둔다",
    async (end) => {
      await renderCanvas([node("a", "code", 0), node("b", "code", 300)], [edge("a", "b")]);

      dragAndDrop(edgeEl("a-b").querySelector(`.react-flow__edgeupdater-${end}`)!, nodeEl("b"));

      expect(store().edges.map((e) => e.id)).toEqual(["a-b"]);
      expect(store().undoStack).toHaveLength(0);
      expect(nodeSearchInput()).not.toBeInTheDocument();
    },
  );

  /** 컨테이너 `l` 의 body 포트에서 자식 `child` 로 이은 그래프에 따로 선 노드 `free` 를 둔다. */
  const renderContainer = (selected: { container?: boolean; free?: boolean }) =>
    renderCanvas(
      [
        node("l", "loop", 0, selected.container),
        { ...node("child", "code", 300), data: { type: "code", label: "child", config: {}, containerId: "l" } },
        node("free", "code", 600, selected.free),
      ],
      [{ ...edge("l", "child"), sourceHandle: "body", targetHandle: "in" }],
    );

  it("자식 있는 컨테이너만 Delete 하면 확인 창을 열고 아무것도 지우거나 기록하지 않는다", async () => {
    await renderContainer({ container: true });

    await pressDelete();

    expect(store().pendingContainerDelete).toMatchObject({ id: "l", childCount: 1 });
    expect(store().nodes.map((n) => n.id)).toEqual(["l", "child", "free"]);
    expect(store().edges.map((e) => e.id)).toEqual(["l-child"]);
    expect(store().undoStack).toHaveLength(0);
  });

  it("컨테이너와 일반 노드를 함께 Delete 하면 일반 노드만 지우고 실행 취소로 되돌린다", async () => {
    await renderContainer({ container: true, free: true });

    await pressDelete();

    expect(store().pendingContainerDelete).toMatchObject({ id: "l" });
    expect(store().nodes.map((n) => n.id)).toEqual(["l", "child"]);
    expect(store().edges.map((e) => e.id)).toEqual(["l-child"]);
    expect(store().undoStack).toHaveLength(1);

    act(() => store().undo());
    expect(store().nodes.map((n) => n.id)).toEqual(["l", "child", "free"]);
  });

  it("Delete 로 노드를 지우면 연결된 엣지도 지우고 실행 취소로 되돌린다", async () => {
    await renderCanvas(
      [node("a", "code", 0), node("b", "code", 300, true), node("c", "code", 600)],
      [edge("a", "b"), edge("b", "c")],
    );

    await pressDelete();

    expect(store().nodes.map((n) => n.id)).toEqual(["a", "c"]);
    expect(store().edges).toEqual([]);
    expect(store().isDirty).toBe(true);
    expect(store().undoStack).toHaveLength(1);

    act(() => store().undo());
    expect(store().nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(store().edges.map((e) => e.id)).toEqual(["a-b", "b-c"]);

    act(() => store().redo());
    expect(store().nodes.map((n) => n.id)).toEqual(["a", "c"]);
    expect(store().edges).toEqual([]);
  });

  it("엣지를 누르면 선택하고 Delete 로 그 엣지만 지운다", async () => {
    await renderCanvas(
      [node("a", "code", 0), node("b", "code", 300), node("c", "code", 600)],
      [edge("a", "b"), edge("b", "c")],
    );

    fireEvent.click(document.querySelector('.react-flow__edge[data-id="a-b"]')!);
    expect(store().edges.filter((e) => e.selected).map((e) => e.id)).toEqual(["a-b"]);
    act(() => useEditorStore.setState({ isDirty: false }));

    await pressDelete();

    expect(store().edges.map((e) => e.id)).toEqual(["b-c"]);
    expect(store().nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(store().isDirty).toBe(true);
    expect(store().undoStack).toHaveLength(1);

    act(() => store().undo());
    expect(store().edges.map((e) => e.id)).toEqual(["a-b", "b-c"]);
  });

  it.each([
    ["수동 트리거뿐이면", [node("t", "manual_trigger", 0, true)]],
    ["없으면", [node("a", "code", 0)]],
  ])("지울 것이 %s 저장하지 않은 상태로 바꾸지 않고 실행 취소 기록도 남기지 않는다", async (_, nodes) => {
    await renderCanvas(nodes);

    await pressDelete();

    expect(store().nodes).toHaveLength(1);
    expect(store().isDirty).toBe(false);
    expect(store().undoStack).toHaveLength(0);
  });

  it("수동 트리거는 Delete 로 지워지지 않는다", async () => {
    await renderCanvas([node("t", "manual_trigger", 0, true), node("b", "code", 300, true)]);

    await pressDelete();

    expect(store().nodes.map((n) => n.id)).toEqual(["t"]);
  });

  it("수동 트리거만 Delete 하면 연결선을 남기고 기록하지 않는다", async () => {
    await renderCanvas(
      [node("t", "manual_trigger", 0, true), node("a", "code", 300)],
      [edge("t", "a")],
    );

    await pressDelete();

    expect(store().edges.map((e) => e.id)).toEqual(["t-a"]);
    expect(store().undoStack).toHaveLength(0);
    expect(store().isDirty).toBe(false);
  });

  it("수동 트리거와 함께 고른 연결선과 노드는 지운다", async () => {
    await renderCanvas(
      [
        node("t", "manual_trigger", 0, true),
        node("a", "code", 300),
        node("b", "code", 600, true),
        node("c", "code", 900),
      ],
      [edge("t", "a", true), edge("t", "b"), edge("t", "c")],
    );

    await pressDelete();

    expect(store().nodes.map((n) => n.id)).toEqual(["t", "a", "c"]);
    expect(store().edges.map((e) => e.id)).toEqual(["t-c"]);
  });

  it("우클릭 메뉴의 「비활성화」는 그 노드만 끄고 다시 누르면 켠다", async () => {
    await renderCanvas([node("a", "code", 0), node("b", "code", 300)]);
    const toggle = (label: string) => {
      fireEvent.contextMenu(nodeEl("a"));
      fireEvent.click(screen.getByText(label));
    };

    toggle("Disable");
    expect(nodeById("a")?.data.isDisabled).toBe(true);
    expect(nodeById("b")?.data.isDisabled).toBeUndefined();
    expect(store().isDirty).toBe(true);

    toggle("Enable");
    expect(nodeById("a")?.data.isDisabled).toBe(false);
  });

  it("빈 곳 우클릭 메뉴의 「전체 선택」은 모든 노드를 선택한다", async () => {
    await renderCanvas([node("a", "code", 0), node("b", "code", 300)]);

    fireEvent.contextMenu(document.querySelector(".react-flow__pane")!);
    fireEvent.click(screen.getByText("Select All"));

    expect(selectedIds()).toEqual(["a", "b"]);
  });

  it("앱 테마와 관계없이 캔버스를 라이트로 그린다", async () => {
    document.documentElement.classList.add("dark");
    try {
      await renderCanvas([node("a", "code", 0)]);
      expect(document.querySelector(".react-flow")).toHaveClass("light");
    } finally {
      document.documentElement.classList.remove("dark");
    }
  });

  it("선택한 엣지와 선택한 노드에 붙은 엣지를 노드 위로 올리지 않는다", async () => {
    await renderCanvas(
      [node("a", "code", 0, true), node("b", "code", 300)],
      [edge("a", "b", true)],
    );

    const wrapper = document.querySelector<SVGGElement>('.react-flow__edge[data-id="a-b"]')
      ?.parentElement;
    expect(wrapper).toBeTruthy();
    expect(wrapper!.style.zIndex).toBe("0");
  });
});

describe("화면 맞춤 여백", () => {
  const bounds = { x: 0, y: 0, width: 100, height: 100 };
  /** 배율을 정하는 여백(px)만 뽑는다. 배율 한계를 없애서 `배율 × 100 = 화면 폭 - 여백 × 2` 가 된다. */
  const paddingPx = (size: number, padding: typeof FIT_VIEW_OPTIONS.padding) =>
    (size - getViewportForBounds(bounds, size, size, 0, Infinity, padding).zoom * 100) / 2;

  it("React Flow v12 의 `padding: 0.2` 와 1px 도 다르지 않다", () => {
    const different: number[] = [];
    for (let size = 200; size <= 4000; size += 1) {
      const v12 = Math.floor((size - size / 1.2) * 0.5);
      if (Math.abs(paddingPx(size, FIT_VIEW_OPTIONS.padding) - v12) > 1e-6) different.push(size);
    }
    expect(different).toEqual([]);
  });

  it("배율을 고정하면 여백과 관계없이 노드가 가운데에 온다", () => {
    const at = (padding: number | `${number}%`) =>
      getViewportForBounds({ x: 40, y: 70, width: 900, height: 80 }, 800, 600, 0.6, 0.6, padding);
    expect(at("5%")).toEqual(at(0));
    expect(at("4.54545455%")).toEqual(at(0));
  });
});
