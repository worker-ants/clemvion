import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  buildSopCardFormData,
  collectSopChanges,
  formatSopValue,
  isSopValueMasked,
  parseSopEditedValue,
  readSopPendingPrompts,
  sopValueEditKind,
  type SopPendingConfirmationValue,
} from "@/lib/conversation/sop-prompts";

/**
 * 수로 읽는 글의 공유 사례. 서버 · 웹채팅 테스트도 같은 파일을 읽는다(CLE-SOP-TURN-VALID-CHECK 「수 표기」).
 * 이 파일(codebase/frontend/src/lib/conversation/__tests__/)에서 다섯 단계 위가 codebase/ 다.
 */
const NUMBER_TEXT = JSON.parse(
  readFileSync(
    path.resolve(__dirname, "../../../../../shared-fixtures/sop/number-text.json"),
    "utf8",
  ),
) as { accepted: Array<[string, number]>; rejected: string[] };

/** CLE-NODE-SOP-CARD 「확인 카드」 대기 출력 모양의 카드 하나. */
const CARD = {
  caseId: "case-1",
  actionId: "act-1",
  version: 3,
  procedureName: "주문 취소",
  actionKind: "delete",
  level: "confirm",
  summary: "주문 #1001 을 취소합니다.",
  values: [
    {
      name: "orderId",
      label: "주문 번호",
      value: "1001",
      source: "api",
      aiGenerated: false,
      needsCheck: false,
      editable: false,
    },
    {
      name: "reason",
      label: "취소 사유",
      value: "단순 변심",
      source: "llm-composed",
      aiGenerated: true,
      needsCheck: true,
      editable: true,
    },
  ],
};

describe("readSopPendingPrompts", () => {
  it("conversationConfig 의 카드와 선택지를 읽는다", () => {
    const prompts = readSopPendingPrompts({
      message: "확인해 주세요",
      pendingConfirmations: [CARD],
      pendingChoices: [
        {
          caseId: "case-2",
          options: [
            { procedureId: "p-refund", label: "환불" },
            { procedureId: "p-exchange", label: "교환" },
          ],
        },
      ],
    });

    expect(prompts.confirmations).toHaveLength(1);
    expect(prompts.confirmations[0]).toMatchObject({
      caseId: "case-1",
      actionId: "act-1",
      version: 3,
      procedureName: "주문 취소",
      actionKind: "delete",
      level: "confirm",
      summary: "주문 #1001 을 취소합니다.",
    });
    expect(prompts.confirmations[0].values.map((v) => v.name)).toEqual([
      "orderId",
      "reason",
    ]);
    expect(prompts.confirmations[0].values[1]).toMatchObject({
      aiGenerated: true,
      needsCheck: true,
      editable: true,
    });
    expect(prompts.choices).toEqual([
      {
        caseId: "case-2",
        options: [
          { procedureId: "p-refund", label: "환불" },
          { procedureId: "p-exchange", label: "교환" },
        ],
      },
    ]);
  });

  it("키가 없거나 config 가 객체가 아니면 빈 목록이다", () => {
    expect(readSopPendingPrompts(null)).toEqual({ confirmations: [], choices: [] });
    expect(readSopPendingPrompts("x")).toEqual({ confirmations: [], choices: [] });
    expect(readSopPendingPrompts({ message: "hi" })).toEqual({
      confirmations: [],
      choices: [],
    });
    // 카드 응답 뒤 store 가 비운 값(null)도 빈 목록이다.
    expect(
      readSopPendingPrompts({ pendingConfirmations: null, pendingChoices: null }),
    ).toEqual({ confirmations: [], choices: [] });
  });

  it("응답 키(caseId · actionId · version)가 빠진 카드와 선택지가 없는 항목은 버린다", () => {
    const prompts = readSopPendingPrompts({
      pendingConfirmations: [
        { ...CARD, actionId: undefined },
        { ...CARD, version: "3" },
        { ...CARD, values: "nope" },
        CARD,
      ],
      pendingChoices: [
        { caseId: "c", options: [] },
        { caseId: "c", options: [{ procedureId: 1, label: "x" }] },
        { options: [{ procedureId: "p", label: "x" }] },
      ],
    });
    expect(prompts.confirmations).toHaveLength(1);
    expect(prompts.confirmations[0].actionId).toBe("act-1");
    expect(prompts.choices).toEqual([]);
  });

  it("summary 가 null 이면 null 로 두고 라벨이 없는 값은 이름을 라벨로 쓴다", () => {
    const prompts = readSopPendingPrompts({
      pendingConfirmations: [
        {
          ...CARD,
          summary: null,
          values: [{ name: "memo", value: "x", source: "user", editable: true }],
        },
      ],
    });
    const card = prompts.confirmations[0];
    expect(card.summary).toBeNull();
    expect(card.values[0]).toMatchObject({
      name: "memo",
      label: "memo",
      aiGenerated: false,
      needsCheck: false,
      editable: true,
    });
  });

  // 승인을 기다리는 카드는 취소만 받는다(CLE-NODE-SOP-CARD 「확인 카드」).
  it("allowedDecisions 를 그대로 읽고 없으면 셋 다 받는 카드로 본다", () => {
    const read = (extra: Record<string, unknown>) =>
      readSopPendingPrompts({ pendingConfirmations: [{ ...CARD, ...extra }] })
        .confirmations[0].allowedDecisions;

    expect(read({})).toEqual(["confirm", "modify", "cancel"]);
    expect(read({ allowedDecisions: ["cancel"] })).toEqual(["cancel"]);
    expect(read({ allowedDecisions: ["confirm", "cancel"] })).toEqual(["confirm", "cancel"]);
  });

  it("allowedDecisions 의 모르는 값은 버리고, 남는 값이 없으면 셋 다 받는 카드로 본다", () => {
    const read = (allowedDecisions: unknown) =>
      readSopPendingPrompts({ pendingConfirmations: [{ ...CARD, allowedDecisions }] })
        .confirmations[0].allowedDecisions;

    expect(read(["cancel", "postpone", 1, null])).toEqual(["cancel"]);
    for (const broken of [[], ["postpone"], "cancel", null, { 0: "cancel" }]) {
      expect(read(broken)).toEqual(["confirm", "modify", "cancel"]);
    }
  });
});

describe("buildSopCardFormData", () => {
  it("확정 · 취소는 카드 키 셋과 decision 만 싣는다", () => {
    expect(buildSopCardFormData(CARD, "confirm")).toEqual({
      decision: "confirm",
      caseId: "case-1",
      actionId: "act-1",
      version: 3,
    });
    expect(buildSopCardFormData(CARD, "cancel", { reason: "무시" })).toEqual({
      decision: "cancel",
      caseId: "case-1",
      actionId: "act-1",
      version: 3,
    });
  });

  it("수정은 고친 값을 changes 에 싣는다", () => {
    expect(buildSopCardFormData(CARD, "modify", { reason: "배송 지연" })).toEqual({
      decision: "modify",
      caseId: "case-1",
      actionId: "act-1",
      version: 3,
      changes: { reason: "배송 지연" },
    });
  });
});

describe("카드 값 표시와 수정", () => {
  it("formatSopValue — 문자열은 그대로, 숫자 · 참거짓은 글로, 객체는 JSON, 없으면 빈 글", () => {
    expect(formatSopValue("abc")).toBe("abc");
    expect(formatSopValue(3)).toBe("3");
    expect(formatSopValue(false)).toBe("false");
    expect(formatSopValue({ a: 1 })).toBe('{"a":1}');
    expect(formatSopValue([1, 2])).toBe("[1,2]");
    expect(formatSopValue(null)).toBe("");
    expect(formatSopValue(undefined)).toBe("");
  });

  it("sopValueEditKind — 원래 값 타입으로 입력 칸을 고른다", () => {
    expect(sopValueEditKind("x")).toBe("text");
    expect(sopValueEditKind(null)).toBe("text");
    expect(sopValueEditKind(1)).toBe("number");
    expect(sopValueEditKind(true)).toBe("boolean");
    expect(sopValueEditKind({})).toBe("json");
    expect(sopValueEditKind([])).toBe("json");
  });

  it("parseSopEditedValue — 숫자 · JSON 칸은 형식이 틀리면 ok: false", () => {
    expect(parseSopEditedValue("text", " a ")).toEqual({ ok: true, value: " a " });
    expect(parseSopEditedValue("number", "12.5")).toEqual({ ok: true, value: 12.5 });
    expect(parseSopEditedValue("number", "")).toEqual({ ok: false });
    expect(parseSopEditedValue("number", "1a")).toEqual({ ok: false });
    expect(parseSopEditedValue("boolean", "true")).toEqual({ ok: true, value: true });
    expect(parseSopEditedValue("boolean", "false")).toEqual({ ok: true, value: false });
    expect(parseSopEditedValue("json", '{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseSopEditedValue("json", "{a:1}")).toEqual({ ok: false });
  });

  it.each(NUMBER_TEXT.accepted)("parseSopEditedValue — 글 %j 은 수 %d 로 바꾼다", (raw, value) => {
    expect(parseSopEditedValue("number", raw)).toEqual({ ok: true, value });
  });

  it.each([...NUMBER_TEXT.rejected, "9".repeat(400), " "])(
    "parseSopEditedValue — 글 %j 은 수로 바꾸지 않는다",
    (raw) => {
      expect(parseSopEditedValue("number", raw)).toEqual({ ok: false });
    },
  );

  it("collectSopChanges — 고칠 수 있고 달라진 값만 싣고 형식이 틀린 칸은 따로 모은다", () => {
    const values: SopPendingConfirmationValue[] = [
      { name: "reason", label: "사유", value: "단순 변심", source: "llm-composed", aiGenerated: true, needsCheck: false, editable: true },
      { name: "qty", label: "수량", value: 1, source: "user", aiGenerated: false, needsCheck: false, editable: true },
      { name: "memo", label: "메모", value: "그대로", source: "user", aiGenerated: false, needsCheck: false, editable: true },
      { name: "orderId", label: "주문", value: "1001", source: "api", aiGenerated: false, needsCheck: false, editable: false },
      { name: "meta", label: "메타", value: { a: 1 }, source: "default", aiGenerated: false, needsCheck: false, editable: true },
    ];
    expect(
      collectSopChanges(values, {
        reason: "배송 지연",
        qty: "2",
        memo: "그대로",
        orderId: "9999",
        meta: "{bad",
      }),
    ).toEqual({ changes: { reason: "배송 지연", qty: 2 }, invalid: ["meta"], masked: [] });
  });

  it("collectSopChanges — 값이 없던 항목은 빈 칸 그대로면 싣지 않고, 글을 넣으면 싣는다", () => {
    const values: SopPendingConfirmationValue[] = [
      { name: "memo", label: "메모", value: null, source: "default", aiGenerated: false, needsCheck: false, editable: true },
      { name: "tag", label: "태그", value: undefined, source: "default", aiGenerated: false, needsCheck: false, editable: true },
    ];
    // 수정 칸은 formatSopValue 로 채우므로 null · undefined 는 빈 칸으로 시작한다.
    expect(collectSopChanges(values, { memo: "", tag: "" })).toEqual({ changes: {}, invalid: [], masked: [] });
    expect(collectSopChanges(values, { memo: "부재 시 문 앞", tag: "" })).toEqual({
      changes: { memo: "부재 시 문 앞" },
      invalid: [],
      masked: [],
    });
  });

  it("collectSopChanges — 가려진 값은 비워 두면 바꾸지 않고, 마스킹 마커가 든 글은 masked 로 모은다", () => {
    const values: SopPendingConfirmationValue[] = [
      { name: "token", label: "토큰", value: "***", source: "api", aiGenerated: false, needsCheck: false, editable: true },
      { name: "auth", label: "인증", value: { key: "[REDACTED]", user: "kim" }, source: "api", aiGenerated: false, needsCheck: false, editable: true },
      { name: "note", label: "메모", value: "원래", source: "user", aiGenerated: false, needsCheck: false, editable: true },
    ];
    // 비워 둔 가려진 값은 바꾸지 않은 것으로 본다. 빈 글로 덮어쓰지 않는다.
    expect(collectSopChanges(values, { token: "", auth: "", note: "원래" })).toEqual({
      changes: {},
      invalid: [],
      masked: [],
    });
    // 마스킹 마커를 그대로 넣거나 객체 안에 남기면 보낼 수 없다. 가려지지 않았던 값에 넣어도 같다.
    expect(
      collectSopChanges(values, {
        token: "***",
        auth: '{"key":"[REDACTED]","user":"lee"}',
        note: "[REDACTED_DEPTH]",
      }),
    ).toEqual({ changes: {}, invalid: [], masked: ["token", "auth", "note"] });
    // 새 값을 넣으면 그 값을 싣는다.
    expect(
      collectSopChanges(values, { token: "new-token", auth: '{"key":"k2","user":"kim"}', note: "원래" }),
    ).toEqual({
      changes: { token: "new-token", auth: { key: "k2", user: "kim" } },
      invalid: [],
      masked: [],
    });
  });

  it("isSopValueMasked — 값이나 그 안의 값이 마스킹 마커면 참이다", () => {
    expect(isSopValueMasked("***")).toBe(true);
    expect(isSopValueMasked({ a: { b: "[REDACTED]" } })).toBe(true);
    expect(isSopValueMasked(["x", "[REDACTED_DEPTH]"])).toBe(true);
    expect(isSopValueMasked("****")).toBe(false);
    expect(isSopValueMasked({ a: 1 })).toBe(false);
    expect(isSopValueMasked(null)).toBe(false);
  });
});
