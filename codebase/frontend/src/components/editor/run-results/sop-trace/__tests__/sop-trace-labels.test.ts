import { describe, expect, it } from "vitest";
import { translate, type Locale, type TFunction } from "@/lib/i18n";
import {
  caseStatusLabel,
  endReasonLabel,
  formatTraceValue,
  handoffReasonLabel,
  valueSourceLabel,
} from "../sop-trace-labels";

const tFor = (locale: Locale): TFunction => (key, params) =>
  translate(locale, key, params);

const TABLES: Array<{
  name: string;
  fn: (t: TFunction, v: string) => string;
  values: string[];
}> = [
  {
    name: "endReason",
    fn: endReasonLabel,
    values: ["completed", "handoff", "user_ended", "max_turns", "error"],
  },
  {
    name: "handoffReason",
    fn: handoffReasonLabel,
    values: [
      "customer_request",
      "unavailable",
      "approval_required",
      "validation_failed",
      "tool_failed",
      "limit",
    ],
  },
  {
    name: "caseStatus",
    fn: caseStatusLabel,
    values: [
      "pending",
      "active",
      "asking",
      "awaiting_choice",
      "awaiting_confirm",
      "blocked_on_lock",
      "idle",
      "done",
      "cancelled",
      "handed_off",
    ],
  },
  {
    name: "valueSource",
    fn: valueSourceLabel,
    values: [
      "user",
      "user-classified",
      "api",
      "previous-output",
      "llm-composed",
      "default",
    ],
  },
];

describe("sop-trace-labels 사전", () => {
  for (const locale of ["ko", "en"] as const) {
    for (const table of TABLES) {
      it(`${table.name} 의 모든 값이 ${locale} 번역을 가진다`, () => {
        const t = tFor(locale);
        for (const v of table.values) {
          const text = table.fn(t, v);
          // 번역 키가 없으면 translate 가 키 문자열을 그대로 돌려준다.
          expect(text, `${table.name}.${v}`).not.toMatch(/^editor\.sopTrace\./);
          expect(text.length).toBeGreaterThan(0);
        }
      });
    }
  }

  it("사전에 없는 값은 원래 값을 그대로 보인다", () => {
    const t = tFor("ko");
    expect(endReasonLabel(t, "brand_new")).toBe("brand_new");
    expect(valueSourceLabel(t, "x")).toBe("x");
  });

  it("Object.prototype 의 키로 번역 키를 찾지 않는다", () => {
    const t = tFor("ko");
    for (const v of ["__proto__", "toString", "constructor", "hasOwnProperty"]) {
      expect(caseStatusLabel(t, v)).toBe(v);
    }
  });
});

describe("formatTraceValue", () => {
  it("undefined 는 빈 문자열이다", () => {
    expect(formatTraceValue(undefined)).toBe("");
  });

  it("문자열은 그대로, 그 밖의 값은 JSON 으로 쓴다", () => {
    expect(formatTraceValue("abc")).toBe("abc");
    expect(formatTraceValue({ a: 1 })).toBe('{"a":1}');
    expect(formatTraceValue(null)).toBe("null");
    expect(formatTraceValue(7)).toBe("7");
  });

  it("JSON.stringify 가 undefined 를 돌려주면 String 으로 바꾼다", () => {
    const fn = () => 1;
    expect(formatTraceValue(fn)).toBe(String(fn));
    expect(formatTraceValue(Symbol("s"))).toBe("Symbol(s)");
  });

  it("순환 참조여도 던지지 않는다", () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(formatTraceValue(a)).toBe("[object Object]");
  });

  it("120자까지는 그대로 두고 121자부터 자른다", () => {
    expect(formatTraceValue("a".repeat(120))).toBe("a".repeat(120));
    expect(formatTraceValue("a".repeat(121))).toBe(`${"a".repeat(120)}…`);
    expect(formatTraceValue("abcdef", 3)).toBe("abc…");
  });
});
