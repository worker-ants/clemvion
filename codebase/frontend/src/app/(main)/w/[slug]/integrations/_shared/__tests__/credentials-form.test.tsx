/**
 * 자격 증명 폼의 필드 설명 — NERV Task CLE-T-JDSC37.
 *
 * 선택형(enum) 필드도 레지스트리의 `description` 을 보여 준다. Email (SMTP) 의 `secure: none`
 * 위험 안내가 이 설명으로 나간다(CLE-INT-AUTH 「Email (SMTP)」).
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { useState } from "react";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CredentialsForm } from "../credentials-form";
import type { AuthVariant } from "@/lib/api/integrations";

afterEach(() => {
  cleanup();
});

function variant(description?: string): AuthVariant {
  return {
    authType: "smtp",
    label: "SMTP",
    fields: [
      {
        key: "secure",
        label: "Security",
        type: "enum",
        required: true,
        enum: ["none", "starttls", "tls"],
        default: "starttls",
        description,
      },
    ],
  };
}

describe("CredentialsForm — 선택형 필드 설명", () => {
  it("선택형 필드 아래에 description 을 보여 준다", () => {
    render(
      <CredentialsForm
        variant={variant("none 은 TLS 를 강제하지 않아요.")}
        values={{}}
        onChange={() => {}}
      />,
    );
    expect(screen.getByLabelText(/Security/)).toBeTruthy();
    expect(screen.getByText("none 은 TLS 를 강제하지 않아요.")).toBeTruthy();
  });

  it("description 이 없으면 설명 줄을 만들지 않는다", () => {
    const { container } = render(
      <CredentialsForm variant={variant()} values={{}} onChange={() => {}} />,
    );
    expect(container.querySelectorAll("p")).toHaveLength(0);
  });
});

/**
 * 기본 헤더처럼 JSON 객체를 받는 칸 — NERV Task CLE-T-81KHAF. 입력 도중의 글자를 다시 JSON 으로 감싸면 한 글자씩 칠 때
 * 따옴표와 역슬래시가 늘어나 손으로는 헤더를 적을 수 없다.
 */
describe("CredentialsForm — JSON 객체 입력", () => {
  const headersVariant: AuthVariant = {
    authType: "none",
    label: "No Authentication",
    fields: [
      {
        key: "default_headers",
        label: "Default Headers",
        type: "record",
        required: false,
      },
    ],
  };
  const onChange = vi.fn();

  function Harness({ initial = {} }: { initial?: Record<string, unknown> }) {
    const [values, setValues] = useState(initial);
    return (
      <>
        <CredentialsForm
          variant={headersVariant}
          values={values}
          onChange={(key, value) => {
            onChange(key, value);
            setValues({ ...values, [key]: value });
          }}
        />
        <button onClick={() => setValues({})}>reset</button>
      </>
    );
  }
  const box = () => screen.getByLabelText("Default Headers");

  it("한 글자씩 쳐도 친 글자가 그대로 남고 객체로 넘어간다", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    // userEvent 는 `{` 를 특수 키로 읽어서 두 번 적는다.
    await user.type(box(), '{{"X-A": "1"}');
    expect(box()).toHaveValue('{"X-A": "1"}');
    expect(onChange).toHaveBeenLastCalledWith("default_headers", {
      "X-A": "1",
    });
  });

  it.each(["{", "[1]", "1", '"x"', "null"])(
    "객체가 아닌 %s 는 친 글자 그대로 넘긴다",
    async (text) => {
      const user = userEvent.setup();
      render(<Harness />);
      await user.click(box());
      await user.paste(text);
      expect(box()).toHaveValue(text);
      expect(onChange).toHaveBeenLastCalledWith("default_headers", text);
    },
  );

  it("모두 지우면 값도 비운다", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ default_headers: { "X-A": "1" } }} />);
    expect(box()).toHaveValue('{\n  "X-A": "1"\n}');
    await user.clear(box());
    expect(box()).toHaveValue("");
    expect(onChange).toHaveBeenLastCalledWith("default_headers", undefined);
  });

  it("폼이 값을 비우면 친 글자도 사라진다", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(box(), '{{"X-A": "1"}');
    await user.click(screen.getByRole("button", { name: "reset" }));
    expect(box()).toHaveValue("");
  });
});
