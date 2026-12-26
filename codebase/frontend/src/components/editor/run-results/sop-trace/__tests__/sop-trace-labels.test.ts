import { describe, expect, it } from "vitest";
import { translate, type Locale, type TFunction } from "@/lib/i18n";
import {
  ERROR_CLASS,
  TOOL_CODE,
  approvalResultLabel,
  approvalStatusLabel,
  caseStatusLabel,
  endReasonLabel,
  errorClassLabel,
  formatTraceValue,
  handoffReasonLabel,
  toolCodeLabel,
  valueSourceLabel,
} from "../sop-trace-labels";
import {
  backendSopToolSourceAvailable,
  readBackendSopErrorClasses,
  readBackendSopToolCodeKeys,
  readBackendSopToolCodes,
} from "@/lib/i18n/__tests__/sop-tool-codes-source";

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
    values: [
      "completed",
      "handoff",
      "user_ended",
      "max_turns",
      "out_of_scope",
      "error",
    ],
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
      "awaiting_approval",
      "blocked_on_lock",
      "idle",
      "done",
      "cancelled",
      "handed_off",
    ],
  },
  {
    name: "approvalStatus",
    fn: approvalStatusLabel,
    values: ["pending", "approved", "rejected", "expired", "closed"],
  },
  {
    name: "approvalResult",
    fn: approvalResultLabel,
    values: ["executed", "failed", "unknown", "not_run", "not_applied"],
  },
  {
    name: "errorClass",
    fn: errorClassLabel,
    values: [
      "not_found",
      "invalid_input",
      "rejected",
      "auth",
      "unavailable",
      "unknown_outcome",
      "output_mismatch",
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
          // 라벨 표에 없는 값은 원래 값이 그대로 나온다.
          expect(text, `${table.name}.${v}`).not.toBe(v);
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

// 표기의 기준은 CLE-SOP-APPROVAL-DATA 「상태」다. 절차집 상세의 승인 목록과 같은 말을 쓴다.
describe("승인 요청의 상태 · 처리 결과 표기", () => {
  it("스펙이 정한 한국어 표기를 쓴다", () => {
    const t = tFor("ko");
    expect(caseStatusLabel(t, "awaiting_approval")).toBe("승인 대기");
    expect(
      ["pending", "approved", "rejected", "expired", "closed"].map((v) => approvalStatusLabel(t, v)),
    ).toEqual(["승인 대기", "승인", "거절", "시한 만료", "종료"]);
    expect(
      ["executed", "failed", "unknown", "not_run", "not_applied"].map((v) => approvalResultLabel(t, v)),
    ).toEqual([
      "실행됨",
      "실행 실패",
      "처리 결과를 확인하지 못함",
      "실행하지 않음",
      "실행하지 않고 대화가 끝남",
    ]);
  });
});

// 도구 실행기 코드 23개(CLE-SOP-TOOL-OWNER 「실행기 코드」). 백엔드 표와의 대조는 아래 describe.runIf 가 한다.
const TOOL_CODES = [
  "SOP_TOOL_NOT_FOUND",
  "SOP_TOOL_INVALID_INPUT",
  "SOP_TOOL_REJECTED",
  "SOP_TOOL_ALREADY_APPLIED",
  "SOP_TOOL_AUTH_FAILED",
  "SOP_TOOL_SCOPE_MISSING",
  "SOP_TOOL_ROLE_DENIED",
  "SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH",
  "SOP_TOOL_CONTRACT_NOT_FOUND",
  "SOP_TOOL_NO_CONNECTION",
  "SOP_TOOL_NO_WORKFLOW",
  "SOP_TOOL_WORKFLOW_NOT_CALLABLE",
  "SOP_TOOL_BINDING_INVALID",
  "SOP_TOOL_CALL_INVALID",
  "SOP_TOOL_SEARCH_NOT_CONFIGURED",
  "SOP_TOOL_UNAVAILABLE",
  "SOP_TOOL_TIMEOUT",
  "SOP_TOOL_TARGET_BUSY",
  "SOP_TOOL_LEDGER_UNAVAILABLE",
  "SOP_TOOL_SEARCH_UNAVAILABLE",
  "SOP_TOOL_UNKNOWN_OUTCOME",
  "SOP_TOOL_ALREADY_STARTED",
  "SOP_TOOL_OUTPUT_MISMATCH",
];

describe("도구 실행기 코드의 짧은 표기", () => {
  for (const locale of ["ko", "en"] as const) {
    it(`23개 코드에 모두 ${locale} 짧은 표기가 있다`, () => {
      const t = tFor(locale);
      for (const code of TOOL_CODES) {
        const text = toolCodeLabel(t, code);
        expect(text, code).not.toBeNull();
        expect(text, code).not.toMatch(/^editor\.sopTrace\./);
      }
    });
  }

  it("코드마다 짧은 표기가 서로 다르다", () => {
    for (const locale of ["ko", "en"] as const) {
      const t = tFor(locale);
      const labels = TOOL_CODES.map((c) => toolCodeLabel(t, c));
      expect(new Set(labels).size, locale).toBe(TOOL_CODES.length);
    }
  });

  it("사전에 없는 코드와 Object.prototype 의 키는 null 이다", () => {
    const t = tFor("ko");
    for (const v of ["SOP_TOOL_BRAND_NEW", "E1", "__proto__", "toString", "constructor"]) {
      expect(toolCodeLabel(t, v), v).toBeNull();
    }
  });

  it("사전에 없는 분류는 원래 값을 그대로 보인다", () => {
    expect(errorClassLabel(tFor("ko"), "brand_new")).toBe("brand_new");
  });
});

describe.runIf(backendSopToolSourceAvailable)(
  "도구 실행기 사전 ↔ 백엔드 코드 표 대조",
  () => {
    it("짧은 표기 사전의 키는 백엔드 SOP_TOOL_CODES 키와 같다", () => {
      expect(Object.keys(TOOL_CODE).sort()).toEqual(
        [...readBackendSopToolCodeKeys()].sort(),
      );
      expect([...TOOL_CODES].sort()).toEqual(
        [...readBackendSopToolCodeKeys()].sort(),
      );
    });

    it("분류 사전의 키는 백엔드 SopErrorClass 유니온과 같다", () => {
      const classes = readBackendSopErrorClasses();
      expect(classes.length).toBeGreaterThan(0);
      expect(Object.keys(ERROR_CLASS).sort()).toEqual([...classes].sort());
    });

    it("백엔드 코드 표의 분류는 모두 분류 사전에 있다", () => {
      for (const { code, errorClass } of readBackendSopToolCodes()) {
        expect(Object.keys(ERROR_CLASS), code).toContain(errorClass);
      }
    });
  },
);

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
