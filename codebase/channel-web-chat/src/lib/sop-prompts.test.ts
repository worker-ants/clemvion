import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildSopCardFormData,
  formatSopValue,
  parseEditedSopValue,
  sopCardKey,
  sopChoicesOf,
  sopConfirmationsOf,
  type SopPendingConfirmation,
} from "./sop-prompts";

// SOP 확인 카드 · 선택지 wire 파싱과 카드 응답 형식(CLE-WEBCHAT-ARCH 「SOP 확인 카드와 선택지」,
// CLE-NODE-SOP-CARD 「확인 카드」 · 「선택지」, NERV Task CLE-T-A5ENNW).

// 수로 읽는 글의 공유 사례. 서버 · 편집기 테스트도 같은 파일을 읽는다(CLE-SOP-TURN-VALID-CHECK 「수 표기」).
// 이 파일(codebase/channel-web-chat/src/lib/)에서 세 단계 위가 codebase/ 다.
const NUMBER_TEXT = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../../shared-fixtures/sop/number-text.json"), "utf8"),
) as { accepted: Array<[string, number]>; rejected: string[] };

const CARD = {
  caseId: "case-1",
  actionId: "act-1",
  version: 3,
  procedureName: "주소 변경",
  actionKind: "update",
  level: "confirm",
  summary: "배송지를 바꿉니다.",
  values: [
    { name: "address", label: "주소", value: "서울시 중구", source: "user", aiGenerated: false, needsCheck: false, editable: true },
    { name: "memo", label: "메모", value: "문 앞", source: "llm-composed", aiGenerated: true, needsCheck: true, editable: true },
    { name: "orderId", label: "주문 번호", value: 1001, source: "api", aiGenerated: false, needsCheck: false, editable: false },
  ],
};

describe("sopConfirmationsOf", () => {
  it("conversationConfig.pendingConfirmations 의 카드를 받은 순서대로 돌려준다", () => {
    const second = { ...CARD, caseId: "case-2", actionId: "act-2", procedureName: "환불" };
    const cards = sopConfirmationsOf({ pendingConfirmations: [CARD, second] });
    expect(cards.map((c) => c.caseId)).toEqual(["case-1", "case-2"]);
    expect(cards[0]).toMatchObject({
      caseId: "case-1",
      actionId: "act-1",
      version: 3,
      procedureName: "주소 변경",
      summary: "배송지를 바꿉니다.",
    });
    expect(cards[0].values).toEqual(CARD.values);
  });

  it("필드가 없거나 배열이 아니면 빈 목록", () => {
    expect(sopConfirmationsOf(undefined)).toEqual([]);
    expect(sopConfirmationsOf({})).toEqual([]);
    expect(sopConfirmationsOf({ pendingConfirmations: "x" })).toEqual([]);
  });

  it("응답 키(caseId · actionId · version)가 맞지 않는 카드는 버린다 — 응답할 수 없는 카드를 그리지 않는다", () => {
    const cards = sopConfirmationsOf({
      pendingConfirmations: [
        { ...CARD, caseId: undefined },
        { ...CARD, actionId: 7 },
        { ...CARD, version: "3" },
        { ...CARD, version: Number.NaN },
        // 승인 버전은 정수다. 서버도 정수가 아니면 응답 형식 에러로 거부하므로 그런 카드는 그리지 않는다.
        { ...CARD, version: 2.5 },
        { ...CARD, version: Number.POSITIVE_INFINITY },
        null,
        "card",
        CARD,
      ],
    });
    expect(cards).toHaveLength(1);
    expect(cards[0].caseId).toBe("case-1");
  });

  it("summary 가 문자열이 아니면 null(요약 없음)로 본다", () => {
    const [nullSummary] = sopConfirmationsOf({ pendingConfirmations: [{ ...CARD, summary: null }] });
    const [missing] = sopConfirmationsOf({ pendingConfirmations: [{ ...CARD, summary: undefined }] });
    expect(nullSummary.summary).toBeNull();
    expect(missing.summary).toBeNull();
  });

  it("값 항목은 name 이 문자열인 것만 받고 빠진 표시 · 이름은 안전한 기본값으로 채운다", () => {
    const [card] = sopConfirmationsOf({
      pendingConfirmations: [
        {
          ...CARD,
          values: [{ name: "a", value: 1 }, { label: "이름 없음" }, null, "x"],
        },
      ],
    });
    expect(card.values).toEqual([
      { name: "a", label: "a", value: 1, source: "", aiGenerated: false, needsCheck: false, editable: false },
    ]);
  });

  it("values 가 배열이 아니면 빈 값 표", () => {
    const [card] = sopConfirmationsOf({ pendingConfirmations: [{ ...CARD, values: undefined }] });
    expect(card.values).toEqual([]);
  });

  // 승인을 기다리는 카드는 취소만 받는다(CLE-NODE-SOP-CARD 「확인 카드」).
  it("allowedDecisions 를 그대로 읽고 없으면 셋 다 받는 카드로 본다", () => {
    const read = (extra: Record<string, unknown>) =>
      sopConfirmationsOf({ pendingConfirmations: [{ ...CARD, ...extra }] })[0].allowedDecisions;
    expect(read({})).toEqual(["confirm", "modify", "cancel"]);
    expect(read({ allowedDecisions: ["cancel"] })).toEqual(["cancel"]);
    expect(read({ allowedDecisions: ["confirm", "cancel"] })).toEqual(["confirm", "cancel"]);
  });

  it("allowedDecisions 의 모르는 값은 버리고, 남는 값이 없으면 셋 다 받는 카드로 본다", () => {
    const read = (allowedDecisions: unknown) =>
      sopConfirmationsOf({ pendingConfirmations: [{ ...CARD, allowedDecisions }] })[0].allowedDecisions;
    expect(read(["cancel", "postpone", 1, null])).toEqual(["cancel"]);
    for (const broken of [[], ["postpone"], "cancel", null, { 0: "cancel" }]) {
      expect(read(broken)).toEqual(["confirm", "modify", "cancel"]);
    }
  });
});

describe("sopChoicesOf", () => {
  it("conversationConfig.pendingChoices 의 선택지를 돌려준다", () => {
    const choices = sopChoicesOf({
      pendingChoices: [
        { caseId: "c1", options: [{ procedureId: "p1", label: "주소 변경" }, { procedureId: "p2", label: "환불" }] },
      ],
    });
    expect(choices).toEqual([
      { caseId: "c1", options: [{ procedureId: "p1", label: "주소 변경" }, { procedureId: "p2", label: "환불" }] },
    ]);
  });

  it("문구가 빈 선택지와 선택지가 하나도 남지 않은 요청 건은 버린다", () => {
    const choices = sopChoicesOf({
      pendingChoices: [
        { caseId: "c1", options: [{ procedureId: "p1", label: "" }, { procedureId: "p2" }, null, { procedureId: "p3", label: "교환" }] },
        { caseId: "c2", options: [{ procedureId: "p9", label: "  " }] },
        { caseId: 3, options: [{ procedureId: "p1", label: "주소 변경" }] },
        { caseId: "c4" },
      ],
    });
    expect(choices).toEqual([{ caseId: "c1", options: [{ procedureId: "p3", label: "교환" }] }]);
  });

  it("필드가 없으면 빈 목록", () => {
    expect(sopChoicesOf(undefined)).toEqual([]);
    expect(sopChoicesOf({ pendingChoices: {} })).toEqual([]);
  });
});

describe("buildSopCardFormData", () => {
  const card = sopConfirmationsOf({ pendingConfirmations: [CARD] })[0] as SopPendingConfirmation;

  it.each(["confirm", "cancel"] as const)("%s → 카드 키 셋과 decision 만 싣는다 · toolCallId 는 없다", (decision) => {
    const data = buildSopCardFormData(card, decision);
    expect(data).toEqual({ decision, caseId: "case-1", actionId: "act-1", version: 3 });
    expect(data).not.toHaveProperty("toolCallId");
    expect(data).not.toHaveProperty("changes");
  });

  it("modify → changes 를 싣는다", () => {
    const data = buildSopCardFormData(card, "modify", { address: "부산시" });
    expect(data).toEqual({
      decision: "modify",
      caseId: "case-1",
      actionId: "act-1",
      version: 3,
      changes: { address: "부산시" },
    });
  });

  it("confirm 에 changes 를 줘도 싣지 않는다 — changes 는 modify 일 때만 받는다", () => {
    expect(buildSopCardFormData(card, "confirm", { address: "부산시" })).not.toHaveProperty("changes");
  });
});

describe("sopCardKey", () => {
  it("같은 카드면 같은 키 · 버전이 다르면 다른 키", () => {
    const base = { caseId: "c", actionId: "a", version: 1 };
    expect(sopCardKey(base)).toBe(sopCardKey({ ...base }));
    expect(sopCardKey(base)).not.toBe(sopCardKey({ ...base, version: 2 }));
  });

  it("구분자가 값 안에 있어도 다른 카드와 키가 겹치지 않는다", () => {
    expect(sopCardKey({ caseId: "a|b", actionId: "c", version: 1 })).not.toBe(
      sopCardKey({ caseId: "a", actionId: "b|c", version: 1 }),
    );
  });
});

describe("formatSopValue", () => {
  it.each<[unknown, string]>([
    ["서울", "서울"],
    [1001, "1001"],
    [0, "0"],
    [true, "true"],
    [null, ""],
    [undefined, ""],
    [{ a: 1 }, '{"a":1}'],
    [[1, 2], "[1,2]"],
  ])("%j → %j", (value, expected) => {
    expect(formatSopValue(value)).toBe(expected);
  });
});

describe("parseEditedSopValue", () => {
  it("원래 값이 숫자면 숫자로 바꾼다", () => {
    expect(parseEditedSopValue(3, "12")).toBe(12);
    expect(parseEditedSopValue(3, " 1.5 ")).toBe(1.5);
  });

  it("숫자로 읽을 수 없으면 글 그대로 보낸다 — 판정은 서버가 한다", () => {
    expect(parseEditedSopValue(3, "열두 개")).toBe("열두 개");
    expect(parseEditedSopValue(3, "")).toBe("");
  });

  // 수 표기는 서버(runner)와 같다. 잘못 바꿔 보내면 서버는 원래 글을 몰라 다른 수로 실행한다.
  it.each(NUMBER_TEXT.accepted)("글 %j 은 수 %d 로 바꾼다", (text, value) => {
    expect(parseEditedSopValue(3, text)).toBe(value);
  });

  it.each([...NUMBER_TEXT.rejected, "9".repeat(400)])("글 %j 은 글 그대로 보낸다", (text) => {
    expect(parseEditedSopValue(3, text)).toBe(text);
  });

  it("원래 값이 불리언이면 true · false 글을 불리언으로 바꾼다", () => {
    expect(parseEditedSopValue(false, "true")).toBe(true);
    expect(parseEditedSopValue(true, "false")).toBe(false);
    expect(parseEditedSopValue(true, "아니요")).toBe("아니요");
  });

  it("원래 값이 객체 · 배열이면 JSON 으로 읽고 읽지 못하면 글 그대로", () => {
    expect(parseEditedSopValue({ a: 1 }, '{"a":2}')).toEqual({ a: 2 });
    expect(parseEditedSopValue([1], "[1,2]")).toEqual([1, 2]);
    expect(parseEditedSopValue({ a: 1 }, "{a:2")).toBe("{a:2");
  });

  it("원래 값이 문자열 · null 이면 글 그대로", () => {
    expect(parseEditedSopValue("서울", "부산")).toBe("부산");
    expect(parseEditedSopValue(null, "12")).toBe("12");
  });
});
