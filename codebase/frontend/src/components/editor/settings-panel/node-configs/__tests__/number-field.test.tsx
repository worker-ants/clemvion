// 숫자 칸의 저장 규칙. 화면에 보이는 값과 저장되는 값이 같아야 한다.
// NERV CLE-WF-NODEPANEL-AUTOFORM 「숫자 칸」.

import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { NumberField } from "../shared";

const box = () => screen.getByRole("spinbutton", { name: "한도" }) as HTMLInputElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });

/** 브라우저가 「-」 처럼 수가 아닌 글자를 받았을 때의 상태. jsdom 은 이 값을 계산하지 않는다. */
function typeBadInput() {
  Object.defineProperty(box(), "validity", {
    configurable: true,
    value: { badInput: true },
  });
  type("");
}

function WithDefault({ initial, onSave }: { initial?: number; onSave: (v: number) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <NumberField
      label="한도"
      value={value}
      defaultValue={30}
      onChange={(v) => {
        onSave(v);
        setValue(v);
      }}
    />
  );
}

function WithoutDefault({
  initial,
  onSave,
}: {
  initial?: number;
  onSave: (v: number | undefined) => void;
}) {
  const [value, setValue] = useState(initial);
  const save = (v: number | undefined) => {
    onSave(v);
    setValue(v);
  };
  return (
    <NumberField
      label="한도"
      value={value}
      onChange={save}
      onClear={() => save(undefined)}
    />
  );
}

describe("NumberField: 기본값이 있는 칸", () => {
  it("저장된 값이 없으면 기본값을 보이고 저장하지는 않는다", () => {
    const onSave = vi.fn();
    render(<WithDefault onSave={onSave} />);

    fireEvent.focus(box());
    fireEvent.blur(box());

    expect(box().value).toBe("30");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("비우면 0 이 아니라 기본값을 저장하고 칸을 벗어나면 그 값을 보인다", () => {
    const onSave = vi.fn();
    render(<WithDefault initial={5} onSave={onSave} />);

    type("");
    expect(onSave.mock.calls).toEqual([[30]]);
    expect(box().value).toBe("");

    fireEvent.blur(box());
    expect(box().value).toBe("30");
  });

  it("비운 뒤 다시 입력하면 입력한 값을 저장한다", () => {
    const onSave = vi.fn();
    render(<WithDefault initial={5} onSave={onSave} />);

    type("");
    type("12");

    expect(onSave.mock.calls).toEqual([[30], [12]]);
    expect(box().value).toBe("12");
  });

  it("0 을 입력하면 0 을 저장한다", () => {
    const onSave = vi.fn();
    render(<WithDefault initial={5} onSave={onSave} />);

    type("0");
    fireEvent.blur(box());

    expect(onSave.mock.calls).toEqual([[0]]);
    expect(box().value).toBe("0");
  });

  it("수가 아닌 글자는 저장하지 않고 칸을 벗어나면 저장된 값을 보인다", () => {
    const onSave = vi.fn();
    render(<WithDefault initial={5} onSave={onSave} />);

    typeBadInput();
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.blur(box());
    expect(box().value).toBe("5");
  });
});

describe("NumberField: 기본값이 없는 칸", () => {
  it("저장된 값이 없으면 빈 칸으로 보인다", () => {
    render(<WithoutDefault onSave={vi.fn()} />);

    expect(box().value).toBe("");
  });

  it("비우면 저장된 값을 지우고 벗어나도 빈 칸이다", () => {
    const onSave = vi.fn();
    render(<WithoutDefault initial={5} onSave={onSave} />);

    type("");
    fireEvent.blur(box());

    expect(onSave.mock.calls).toEqual([[undefined]]);
    expect(box().value).toBe("");
  });

  it("0 을 입력하면 0 을 저장한다", () => {
    const onSave = vi.fn();
    render(<WithoutDefault onSave={onSave} />);

    type("0");

    expect(onSave.mock.calls).toEqual([[0]]);
    expect(box().value).toBe("0");
  });

  it("수가 아닌 글자는 저장된 값을 지우지 않는다", () => {
    const onSave = vi.fn();
    render(<WithoutDefault initial={5} onSave={onSave} />);

    typeBadInput();
    fireEvent.blur(box());

    expect(onSave).not.toHaveBeenCalled();
    expect(box().value).toBe("5");
  });
});

describe("NumberField: 비우면 값을 지우지만 보이는 기본값이 있는 칸", () => {
  it("저장된 값을 지우고 칸을 벗어나면 기본값을 보인다", () => {
    const onChange = vi.fn();
    const onClear = vi.fn();
    const props = { label: "한도", defaultValue: 0.7, onChange, onClear };
    const { rerender } = render(<NumberField {...props} value={0.4} />);

    type("");
    rerender(<NumberField {...props} value={undefined} />);
    expect(box().value).toBe("");

    fireEvent.blur(box());
    expect(box().value).toBe("0.7");
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });
});
