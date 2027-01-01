import { afterEach, describe, expect, it } from "vitest";
import {
  definitionAnchorId,
  edgeTargetId,
  extendsChain,
  fieldPathCandidates,
  groupIssues,
  guideEmbeddingLength,
  indexIssues,
  locateIssue,
  readDefinition,
  tabForKind,
} from "../definition-model";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";

function issue(partial: Partial<ProcedureBookCheckIssue>): ProcedureBookCheckIssue {
  return {
    severity: "error",
    code: "x",
    kind: "procedure",
    target: "p1",
    message: "m",
    ...partial,
  };
}

describe("tabForKind", () => {
  it("개념 체계 네 종류는 개념 체계 탭, 나머지는 같은 이름의 탭으로 보내요", () => {
    expect(tabForKind("class")).toBe("ontology");
    expect(tabForKind("instance")).toBe("ontology");
    expect(tabForKind("relation")).toBe("ontology");
    expect(tabForKind("edge")).toBe("ontology");
    expect(tabForKind("procedure")).toBe("procedures");
    expect(tabForKind("tool")).toBe("tools");
    expect(tabForKind("guide")).toBe("guides");
  });
});

describe("fieldPathCandidates", () => {
  it("긴 경로부터 한 조각씩 줄여 가며 후보를 내요", () => {
    expect(fieldPathCandidates("action.outcomeCheck.toolId")).toEqual([
      "action.outcomeCheck.toolId",
      "action.outcomeCheck",
      "action",
    ]);
    expect(fieldPathCandidates("needs.주문번호.acquire[0]")).toEqual([
      "needs.주문번호.acquire[0]",
      "needs.주문번호.acquire",
      "needs.주문번호",
      "needs",
    ]);
    expect(fieldPathCandidates(undefined)).toEqual([]);
    expect(fieldPathCandidates("")).toEqual([]);
  });
});

describe("groupIssues", () => {
  it("오류와 경고로 나누고 그 안에서 대상 종류 순서로 묶어요", () => {
    const grouped = groupIssues([
      issue({ severity: "warning", kind: "guide", target: "g1" }),
      issue({ severity: "error", kind: "tool", target: "t1" }),
      issue({ severity: "error", kind: "class", target: "c1" }),
      issue({ severity: "error", kind: "tool", target: "t2" }),
    ]);

    expect(grouped.errors.map((g) => [g.kind, g.issues.map((i) => i.target)])).toEqual([
      ["class", ["c1"]],
      ["tool", ["t1", "t2"]],
    ]);
    expect(grouped.warnings.map((g) => g.kind)).toEqual(["guide"]);
  });
});

describe("indexIssues", () => {
  it("대상별로 모으고 잘린 대상은 온전한 ID 로 보지 않아요", () => {
    const whole = issue({ target: "p1" });
    const index = indexIssues([whole, issue({ target: "p1", targetTruncated: true })]);

    expect(index.get(definitionAnchorId("procedure", "p1"))).toEqual([whole]);
  });
});

describe("guideEmbeddingLength", () => {
  it("제목 · 빈 줄 · 본문을 이은 글을 코드 포인트로 세요", () => {
    expect(guideEmbeddingLength("제목", "본문")).toBe(6);
    // 이모지 하나는 UTF-16 으로 2 단위지만 한 글자로 센다.
    expect(guideEmbeddingLength("😀", "")).toBe(3);
  });
});

describe("extendsChain", () => {
  it("자기에서 시작해 extends 를 따라 올라가고 순환이면 멈춰요", () => {
    const procedures = [
      { id: "a" },
      { id: "b", extends: "a" },
      { id: "c", extends: "b" },
      { id: "x", extends: "y" },
      { id: "y", extends: "x" },
    ];
    expect(extendsChain(procedures, "c")).toEqual(["c", "b", "a"]);
    expect(extendsChain(procedures, "a")).toEqual(["a"]);
    expect(extendsChain(procedures, "x")).toEqual(["x", "y"]);
  });
});

describe("readDefinition", () => {
  it("모양이 틀린 값은 빈 목록으로 읽고 id 가 없는 항목은 버려요", () => {
    const parsed = readDefinition({
      ontology: { classes: [{ id: "c1" }, { label: "no id" }], edges: "bad" },
      procedures: [{ id: "p1", label: "P" }],
      tools: null,
    });
    expect(parsed.classes.map((c) => c.id)).toEqual(["c1"]);
    expect(parsed.edges).toEqual([]);
    expect(parsed.procedures.map((p) => p.id)).toEqual(["p1"]);
    expect(parsed.tools).toEqual([]);
    expect(parsed.guides).toEqual([]);
  });
});

describe("locateIssue", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("대상 안에서 경로가 가장 길게 맞는 필드를 찾고 없으면 대상 자체를 돌려줘요", () => {
    document.body.innerHTML = `
      <div id="${definitionAnchorId("procedure", "p1")}">
        <div data-field-path="action"><span data-field-path="action.toolId"></span></div>
      </div>`;

    expect(
      locateIssue(issue({ target: "p1", path: "action.toolId" }))?.getAttribute(
        "data-field-path",
      ),
    ).toBe("action.toolId");
    expect(
      locateIssue(issue({ target: "p1", path: "action.outcomeCheck.toolId" }))?.getAttribute(
        "data-field-path",
      ),
    ).toBe("action");
    expect(locateIssue(issue({ target: "p1", path: "next" }))?.id).toBe(
      definitionAnchorId("procedure", "p1"),
    );
  });

  it("순환 대상(a → b → a)은 첫 절차로, 없는 대상은 null 로 답해요", () => {
    document.body.innerHTML = `<div id="${definitionAnchorId("procedure", "a")}"></div>`;

    expect(locateIssue(issue({ target: "a → b → a" }))?.id).toBe(
      definitionAnchorId("procedure", "a"),
    );
    expect(locateIssue(issue({ target: "zzz" }))).toBeNull();
  });

  it("잘린 대상의 마지막 ID 로는 찾지 않아요", () => {
    document.body.innerHTML = ["a", "ab"]
      .map((id) => `<div id="${definitionAnchorId("procedure", id)}"></div>`)
      .join("");

    expect(locateIssue(issue({ target: "a → ab", targetTruncated: true }))?.id).toBe(
      definitionAnchorId("procedure", "a"),
    );
    expect(locateIssue(issue({ target: "ab", targetTruncated: true }))).toBeNull();
  });

  it("잘린 경로로는 필드를 찾지 않고 대상까지만 가요", () => {
    document.body.innerHTML = `
      <div id="${definitionAnchorId("procedure", "p1")}"><div data-field-path="action"></div></div>`;

    expect(locateIssue(issue({ target: "p1", path: "action", pathTruncated: true }))?.id).toBe(
      definitionAnchorId("procedure", "p1"),
    );
  });

  it("간선 ID 는 서버와 같은 <from>-<name>-><to> 모양이에요", () => {
    expect(edgeTargetId({ from: "order", name: "has", to: "item" })).toBe("order-has->item");
  });
});
