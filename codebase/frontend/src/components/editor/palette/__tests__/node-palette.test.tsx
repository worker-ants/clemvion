import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import fs from "node:fs";
import path from "node:path";
import GithubSlugger from "github-slugger";
import { editor as koEditor } from "@/lib/i18n/dict/ko/editor";
import { editor as enEditor } from "@/lib/i18n/dict/en/editor";

vi.mock("../../canvas/node-icon", () => ({
  NodeIcon: ({ name }: { name: string }) => (
    <span data-testid="node-icon">{name}</span>
  ),
}));

const { addNodeFromPaletteMock } = vi.hoisted(() => ({
  addNodeFromPaletteMock: vi.fn(),
}));
vi.mock("@/lib/stores/palette-canvas-bridge", () => ({
  addNodeFromPalette: addNodeFromPaletteMock,
  registerPaletteCanvasBridge: vi.fn(),
}));

import { NodePalette } from "../node-palette";
import { useNodeDefinitionsStore } from "@/lib/stores/node-definitions-store";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type { NodeDefinition } from "@/lib/node-definitions";

function makeNode(
  type: string,
  category: NodeDefinition["category"],
  label: string,
): NodeDefinition {
  return {
    type,
    category,
    label,
    description: "",
    icon: "Box",
    color: "#000",
    inputs: [],
    outputs: [],
    defaultConfig: {},
    configSchema: {},
  };
}

beforeEach(() => {
  addNodeFromPaletteMock.mockClear();
  useLocaleStore.setState({ locale: "en" });
  useNodeDefinitionsStore.setState({
    status: "ready",
    error: null,
    categories: [
      {
        id: "trigger",
        label: "Trigger",
        icon: "Zap",
        color: "#F59E0B",
        order: 0,
      },
      {
        id: "logic",
        label: "Logic",
        icon: "GitBranch",
        color: "#3B82F6",
        order: 1,
      },
      { id: "ai", label: "AI", icon: "Sparkles", color: "#10B981", order: 3 },
    ],
    order: ["manual_trigger", "if_else", "ai_agent"],
    definitions: {
      manual_trigger: makeNode("manual_trigger", "trigger", "Manual Trigger"),
      if_else: makeNode("if_else", "logic", "If/Else"),
      ai_agent: makeNode("ai_agent", "ai", "AI Agent"),
    },
  });
});

// PaletteItem 노드도 role=button(§4.2 클릭 추가) 이라, 카테고리 헤더는 testid 로 질의한다.
const categoryHeaders = () => screen.getAllByTestId("palette-category-header");
const categoryHeaderByText = (text: string) =>
  categoryHeaders().find((h) => (h.textContent ?? "").includes(text));

describe("NodePalette", () => {
  it("renders all category headers from the store in order", () => {
    render(<NodePalette />);
    const labels = categoryHeaders().map((h) => h.textContent ?? "");
    expect(labels[0]).toContain("Trigger");
    expect(labels[1]).toContain("Logic");
    expect(labels[2]).toContain("AI");
  });

  it("applies each category's color as a bullet background", () => {
    render(<NodePalette />);
    const triggerHeader = categoryHeaderByText("Trigger")!;
    const bullet = triggerHeader.querySelector("span.h-2.w-2");
    expect(bullet).toBeTruthy();
    expect((bullet as HTMLElement).style.backgroundColor).toBe(
      "rgb(245, 158, 11)",
    );
  });

  it("lists nodes under their category", () => {
    render(<NodePalette />);
    expect(screen.getByText("Manual Trigger")).toBeInTheDocument();
    expect(screen.getByText("If/Else")).toBeInTheDocument();
    expect(screen.getByText("AI Agent")).toBeInTheDocument();
  });

  it("collapses a category when its header is clicked", async () => {
    const user = userEvent.setup();
    render(<NodePalette />);
    const aiHeader = categoryHeaderByText("AI")!;
    expect(screen.getByText("AI Agent")).toBeInTheDocument();
    await user.click(aiHeader);
    expect(screen.queryByText("AI Agent")).not.toBeInTheDocument();
  });

  it("hides categories whose filtered node count is zero", async () => {
    const user = userEvent.setup();
    render(<NodePalette />);
    const search = screen.getByPlaceholderText("Search nodes...");
    await user.type(search, "manual");
    expect(categoryHeaderByText("Logic")).toBeUndefined();
    expect(categoryHeaderByText("Trigger")).toBeTruthy();
  });

  it("omits categories not present in the store (no hardcoded list)", () => {
    useNodeDefinitionsStore.setState({
      categories: [
        {
          id: "logic",
          label: "Logic",
          icon: "GitBranch",
          color: "#3B82F6",
          order: 1,
        },
      ],
    });
    render(<NodePalette />);
    expect(categoryHeaderByText("Trigger")).toBeUndefined();
    const logicHeader = categoryHeaderByText("Logic")!;
    expect(within(logicHeader).getByText("Logic")).toBeInTheDocument();
  });

  it("collapses the whole palette to an icon rail and reopens it (§4.2)", async () => {
    const user = userEvent.setup();
    render(<NodePalette />);
    // 접기 → 카테고리 헤더가 사라지고 펼치기 버튼만 남는다.
    await user.click(screen.getByLabelText("Collapse palette"));
    expect(screen.queryAllByTestId("palette-category-header")).toHaveLength(0);
    // 다시 펼치기.
    await user.click(screen.getByLabelText("Expand palette"));
    expect(categoryHeaders().length).toBeGreaterThan(0);
  });

  it("clicking a palette item adds the node via the canvas bridge (§4.2)", async () => {
    const user = userEvent.setup();
    render(<NodePalette />);
    await user.click(screen.getByText("If/Else"));
    expect(addNodeFromPaletteMock).toHaveBeenCalledWith("if_else");
  });

  it("Enter/Space on a focused palette item also adds the node (§4.2 a11y)", () => {
    render(<NodePalette />);
    const item = screen.getByText("AI Agent").closest('[role="button"]')!;
    fireEvent.keyDown(item, { key: "Enter" });
    expect(addNodeFromPaletteMock).toHaveBeenCalledWith("ai_agent");
    addNodeFromPaletteMock.mockClear();
    fireEvent.keyDown(item, { key: " " });
    expect(addNodeFromPaletteMock).toHaveBeenCalledWith("ai_agent");
  });
});

describe("NodePalette — SOP 에이전트 도움말 (CLE-SOP 「어느 노드로 시작할까」)", () => {
  beforeEach(() => {
    useNodeDefinitionsStore.setState({
      order: ["ai_agent", "sop_agent"],
      definitions: {
        ai_agent: makeNode("ai_agent", "ai", "AI Agent"),
        sop_agent: makeNode("sop_agent", "ai", "SOP Agent"),
      },
    });
  });

  it("SOP 에이전트 항목에만 도움말 버튼을 붙여요", () => {
    render(<NodePalette />);

    expect(
      screen.getByRole("button", { name: "SOP Agent help" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "AI Agent help" }),
    ).not.toBeInTheDocument();
  });

  it("도움말을 열면 질문 넷과 가이드 링크를 보여 주고 노드는 더하지 않아요", async () => {
    const user = userEvent.setup();
    render(<NodePalette />);

    await user.click(screen.getByRole("button", { name: "SOP Agent help" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(4);
    expect(
      within(dialog).getByText(
        "Does the conversation end by changing state, such as an order, reservation, or account?",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("link").getAttribute("href")).toBe(
      "/docs/02-nodes/ai#which-node-should-i-start-with",
    );
    expect(addNodeFromPaletteMock).not.toHaveBeenCalled();
  });

  it("한국어로는 CLE-SOP 의 질문 문장을 그대로 보여요", async () => {
    useLocaleStore.setState({ locale: "ko" });
    const user = userEvent.setup();
    render(<NodePalette />);

    await user.click(screen.getByRole("button", { name: /도움말$/ }));

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "대화 끝에 주문 · 예약 · 계정 같은 상태가 바뀌나요?",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("link").getAttribute("href")).toBe(
      "/docs/02-nodes/ai#어느-노드로-시작할까요",
    );
  });
});

describe("팔레트 도움말 가이드 링크 앵커", () => {
  // 가이드 제목을 바꾸면 앵커가 깨지므로 사전의 앵커가 실제 제목의 slug 와 같은지 본다.
  const DOCS_DIR = path.resolve(__dirname, "../../../../content/docs/02-nodes");

  it.each([
    ["ko", "ai.mdx", koEditor.paletteHelp.sopAgent],
    ["en", "ai.en.mdx", enEditor.paletteHelp.sopAgent],
  ] as const)("%s 가이드에 같은 제목의 절이 있어요", (_locale, file, help) => {
    const source = fs.readFileSync(path.join(DOCS_DIR, file), "utf-8");
    const headings = source
      .split("\n")
      .filter((line) => /^#{2,4} /.test(line))
      .map((line) => line.replace(/^#+ /, "").trim());
    expect(headings).toContain(help.title);
    expect(help.docsAnchor).toBe(`#${new GithubSlugger().slug(help.title)}`);
  });
});
