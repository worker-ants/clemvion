// 변환 노드의 숫자 칸 두 개(수식의 피연산자, 날짜 연산의 양)는 같은 숫자 칸 규칙을 쓴다.
// NERV CLE-WF-NODEPANEL-AUTOFORM 「숫자 칸」.

import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DateOpFields, MathOpFields } from "../transform/ops";
import type { TransformOperation } from "@/types/transform";

type MathOp = Extract<TransformOperation, { type: "math_op" }>;
type DateOp = Extract<TransformOperation, { type: "date_op" }>;

const box = () => screen.getByRole("spinbutton") as HTMLInputElement;

function MathForm({ onSave }: { onSave: (v: unknown) => void }) {
  const [op, setOp] = useState({
    type: "math_op",
    field: "price",
    operation: "multiply",
    operand: 3,
  } as MathOp);
  return (
    <MathOpFields
      op={op}
      onChange={(next) => {
        onSave((next as MathOp).operand);
        setOp(next as MathOp);
      }}
    />
  );
}

function DateForm({ onSave }: { onSave: (v: unknown) => void }) {
  const [op, setOp] = useState({
    type: "date_op",
    field: "at",
    operation: "add",
    args: { amount: 3, unit: "days" },
  } as DateOp);
  return (
    <DateOpFields
      op={op}
      onChange={(next) => {
        onSave((next as DateOp).args);
        setOp(next as DateOp);
      }}
    />
  );
}

describe("변환 노드의 숫자 칸", () => {
  it("피연산자를 비우면 칸을 벗어날 때까지 빈 칸으로 둔다", () => {
    const onSave = vi.fn();
    render(<MathForm onSave={onSave} />);

    fireEvent.change(box(), { target: { value: "" } });
    expect(box().value).toBe("");
    expect(onSave.mock.calls).toEqual([[0]]);

    fireEvent.blur(box());
    expect(box().value).toBe("0");
  });

  it("「-」 만 입력한 동안에는 0 을 저장하지 않아서 음수를 이어 쓸 수 있다", () => {
    const onSave = vi.fn();
    render(<MathForm onSave={onSave} />);

    Object.defineProperty(box(), "validity", {
      configurable: true,
      value: { badInput: true },
    });
    fireEvent.change(box(), { target: { value: "" } });
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.change(box(), { target: { value: "-5" } });
    expect(onSave.mock.calls).toEqual([[-5]]);
  });

  it("날짜 연산의 양을 비워도 단위는 남는다", () => {
    const onSave = vi.fn();
    render(<DateForm onSave={onSave} />);

    fireEvent.change(box(), { target: { value: "" } });

    expect(box().value).toBe("");
    expect(onSave.mock.calls).toEqual([[{ amount: 0, unit: "days" }]]);
  });
});
