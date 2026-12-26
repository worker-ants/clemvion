// auto-form 숫자 칸. 기본값은 백엔드 스키마의 `default` 다.
// NERV CLE-WF-NODEPANEL-AUTOFORM 「숫자 칸」.

import { useState } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type { JsonSchemaNode } from "@/lib/node-definitions";
import { SchemaForm } from "../schema-form";

const SCHEMA: JsonSchemaNode = {
  type: "object",
  properties: {
    maxTurns: { type: "number", default: 20, ui: { label: "Max Turns" } },
    maxTokens: { type: "number", ui: { label: "Max Tokens" } },
  },
};

const onSave = vi.fn();

function Form({ initial }: { initial: Record<string, unknown> }) {
  const [value, setValue] = useState(initial);
  return (
    <SchemaForm
      schema={SCHEMA}
      value={value}
      onChange={(next) => {
        onSave(JSON.parse(JSON.stringify(next)));
        setValue(next);
      }}
    />
  );
}

const boxes = () => screen.getAllByRole("spinbutton") as HTMLInputElement[];

describe("auto-form 숫자 칸", () => {
  beforeEach(() => {
    onSave.mockClear();
    useLocaleStore.setState({ locale: "en" });
  });

  it("저장된 값이 없으면 스키마 기본값을 보이고 기본값이 없으면 빈 칸이다", () => {
    render(<Form initial={{}} />);

    expect(boxes().map((b) => b.value)).toEqual(["20", ""]);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("null 도 저장된 값이 없는 것으로 본다", () => {
    render(<Form initial={{ maxTurns: null, maxTokens: null }} />);

    expect(boxes().map((b) => b.value)).toEqual(["20", ""]);
  });

  it("기본값이 있는 칸을 비우면 기본값을 저장한다", () => {
    render(<Form initial={{ maxTurns: 5 }} />);

    fireEvent.change(boxes()[0], { target: { value: "" } });

    expect(onSave.mock.calls).toEqual([[{ maxTurns: 20 }]]);
  });

  it("기본값이 없는 칸을 비우면 저장된 값을 지운다", () => {
    render(<Form initial={{ maxTurns: 5, maxTokens: 100 }} />);

    fireEvent.change(boxes()[1], { target: { value: "" } });
    fireEvent.blur(boxes()[1]);

    expect(onSave.mock.calls).toEqual([[{ maxTurns: 5 }]]);
    expect(boxes()[1].value).toBe("");
  });

  it("0 을 저장한 칸은 0 으로 보인다", () => {
    render(<Form initial={{ maxTurns: 0, maxTokens: 0 }} />);

    expect(boxes().map((b) => b.value)).toEqual(["0", "0"]);
  });
});
