import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { NeedsEditor } from "../procedure-needs-editor";
import { createWrapper } from "./procedure-book-fixtures";

/** 필요한 값의 값 이름(`type.labels`) 편집. 근거: NERV `CLE-SOP-BOOK-SCHEMA` 「값 이름」. */

const TOOL_CALLS = { readDataTools: [], toolInputs: {} } as unknown as Parameters<typeof NeedsEditor>[0]["toolCalls"];

function setup(type: Record<string, unknown>) {
  const saved = vi.fn<(type: unknown) => void>();
  function Harness() {
    const [needs, setNeeds] = useState<Record<string, unknown>>({ reason: { type } });
    return (
      <NeedsEditor
        needs={needs}
        index={0}
        set={(_, __, value) => {
          const next = value as Record<string, { type: unknown }>;
          setNeeds(next);
          saved(next.reason.type);
        }}
        toolCalls={TOOL_CALLS}
        needNames={[]}
      />
    );
  }
  render(<Harness />, { wrapper: createWrapper() });
  return { saved };
}

const field = (path: string) => document.querySelector<HTMLElement>(`[data-field-path="needs.reason.type.${path}"]`);

describe("값 이름 편집", () => {
  afterEach(cleanup);

  it("선택형은 허용 값마다 이름 칸을 두고 이름만 바꾼다", () => {
    const { saved } = setup({ kind: "enum", values: ["A", "B"], labels: { A: "고객 변심" } });
    expect(screen.getByRole("textbox", { name: "A 의 이름" })).toHaveValue("고객 변심");
    fireEvent.change(screen.getByRole("textbox", { name: "B 의 이름" }), { target: { value: "배송 지연" } });
    expect(saved).toHaveBeenLastCalledWith({
      kind: "enum",
      values: ["A", "B"],
      labels: { A: "고객 변심", B: "배송 지연" },
    });
  });

  it("마지막 이름을 비우면 labels 를 지운다", () => {
    const { saved } = setup({ kind: "enum", values: ["A"], labels: { A: "고객 변심" } });
    fireEvent.change(screen.getByRole("textbox", { name: "A 의 이름" }), { target: { value: "" } });
    expect(saved).toHaveBeenLastCalledWith({ kind: "enum", values: ["A"] });
  });

  it("허용 값을 지우면 그 값의 이름도 지운다", () => {
    const { saved } = setup({ kind: "enum", values: ["A", "B"], labels: { A: "고객 변심", B: "배송 지연" } });
    const values = within(field("values")!).getByRole("textbox");
    fireEvent.change(values, { target: { value: "A" } });
    fireEvent.blur(values);
    expect(saved).toHaveBeenLastCalledWith({ kind: "enum", values: ["A"], labels: { A: "고객 변심" } });
  });

  it("허용 값에 없는 값의 이름도 보여 지울 수 있다", () => {
    const { saved } = setup({ kind: "enum", values: ["A"], labels: { A: "고객 변심", Z: "옛 이름" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Z 의 이름" }), { target: { value: "" } });
    expect(saved).toHaveBeenLastCalledWith({ kind: "enum", values: ["A"], labels: { A: "고객 변심" } });
  });

  it("글자 값은 JSON 으로 쓴다", () => {
    const { saved } = setup({ kind: "string" });
    const input = within(field("labels")!).getByRole("textbox");
    fireEvent.change(input, { target: { value: '{ "T": "배송 완료" }' } });
    fireEvent.blur(input);
    expect(saved).toHaveBeenLastCalledWith({ kind: "string", labels: { T: "배송 완료" } });
  });

  it("이름을 쓸 수 없는 종류에는 칸을 두지 않는다", () => {
    setup({ kind: "number" });
    expect(field("labels")).toBeNull();
  });
});
