import { describe, expect, it } from "vitest";
import { definitionToYaml } from "../definition-yaml";

describe("definitionToYaml", () => {
  it("객체 · 배열을 블록 형식으로, 문자열은 큰따옴표로 써요", () => {
    expect(
      definitionToYaml({
        formatVersion: 1,
        procedures: [{ id: "refund", label: "환불 \"접수\"\n둘째 줄", entry: true, next: [] }],
        ontology: { classes: [], relations: {} },
        tools: [{ id: "t", default: null, topK: 2.5 }],
      }),
    ).toBe(
      [
        "formatVersion: 1",
        "procedures:",
        "  -",
        '    id: "refund"',
        '    label: "환불 \\"접수\\"\\n둘째 줄"',
        "    entry: true",
        "    next: []",
        "ontology:",
        "  classes: []",
        "  relations: {}",
        "tools:",
        "  -",
        '    id: "t"',
        "    default: null",
        "    topK: 2.5",
        "",
      ].join("\n"),
    );
  });

  it("평범하지 않은 키와 중첩 배열은 따옴표 · 들여쓰기로 구분해요", () => {
    expect(definitionToYaml({ "a b": { "==": [{ var: "x" }, "y"] }, "": ["z", ["w"]] })).toBe(
      [
        '"a b":',
        '  "==":',
        "    -",
        '      var: "x"',
        '    - "y"',
        '"":',
        '  - "z"',
        "  -",
        '    - "w"',
        "",
      ].join("\n"),
    );
  });

  it("yes · null 처럼 읽힐 수 있는 키는 따옴표로 감싸요", () => {
    expect(definitionToYaml({ yes: 1, null: 2, true: 3, "1": 4 })).toBe(
      ['"1": 4', '"yes": 1', '"null": 2', '"true": 3', ""].join("\n"),
    );
  });
});
