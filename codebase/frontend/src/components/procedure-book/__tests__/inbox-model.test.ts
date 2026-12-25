import { describe, expect, it } from "vitest";
import {
  chunkIds,
  countItems,
  embeddableIds,
  openItems,
  reclassifyTargets,
  referenceTexts,
  representativeItem,
} from "../inbox-model";
import { makeInbox, makeInboxGroup, makeInboxItem } from "./inbox-fixtures";

describe("보강함 묶음에서 고르는 값", () => {
  it("대표는 먼저 들어온 항목이라 새 항목이 와도 바뀌지 않아요", () => {
    const group = makeInboxGroup([makeInboxItem(3), makeInboxItem(1), makeInboxItem(2)]);
    expect(representativeItem(group).id).toBe(1);
    expect(representativeItem(makeInboxGroup([...group.items, makeInboxItem(9)])).id).toBe(1);
  });

  it("열린 항목은 새 항목과 검토 중인 항목이에요", () => {
    const group = makeInboxGroup([
      makeInboxItem(1),
      makeInboxItem(2, { status: "reviewing" }),
      makeInboxItem(3, { status: "resolved" }),
      makeInboxItem(4, { status: "dismissed" }),
    ]);
    expect(openItems(group).map((item) => item.id)).toEqual([2, 1]);
  });

  it("다시 분류는 오래된 20건을 고르고 남은 수를 알려 줘요", () => {
    const group = makeInboxGroup(Array.from({ length: 23 }, (_, i) => makeInboxItem(i + 1)));
    const { ids, remaining } = reclassifyTargets(group);
    expect(ids).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(remaining).toBe(3);
  });

  it("다시 분류에서 닫힌 항목과 원문이 없는 항목은 빼요", () => {
    const group = makeInboxGroup([
      makeInboxItem(1, { status: "dismissed" }),
      makeInboxItem(2, { text: null, textState: "missing" }),
      makeInboxItem(3, { textState: "cut" }),
    ]);
    expect(reclassifyTargets(group)).toEqual({ ids: [3], remaining: 0 });
  });

  it("참고 글은 최신부터 5건이고 같은 글과 원문 없는 항목은 빼요", () => {
    const items = [
      makeInboxItem(1, { text: "가장 오래된 글" }),
      ...[2, 3, 4, 5].map((id) => makeInboxItem(id)),
      makeInboxItem(6, { text: null, textState: "missing" }),
      makeInboxItem(7, { text: "같은 글" }),
      makeInboxItem(8, { text: " 같은  글 " }),
    ];
    expect(referenceTexts(makeInboxGroup(items))).toEqual([
      " 같은  글 ",
      "message 5",
      "message 4",
      "message 3",
      "message 2",
    ]);
  });

  it("종류마다 항목 수를 세요", () => {
    const inbox = makeInbox([
      makeInboxGroup([makeInboxItem(1), makeInboxItem(2)]),
      makeInboxGroup([makeInboxItem(3)], { kind: "procedure" }),
    ]);
    expect(countItems(inbox.groups, "concept")).toBe(2);
    expect(countItems(inbox.groups, "procedure")).toBe(1);
  });

  it("임베딩을 물을 항목은 원문이 있는 것만 고르고 100건씩 나눠요", () => {
    const items = Array.from({ length: 150 }, (_, i) => makeInboxItem(i + 1));
    const inbox = makeInbox([
      makeInboxGroup(items),
      makeInboxGroup([makeInboxItem(500, { text: null, textState: "missing" })]),
    ]);
    const ids = embeddableIds(inbox.groups);
    expect(ids).toHaveLength(150);
    expect(ids).not.toContain(500);
    expect(chunkIds(ids, 100).map((chunk) => chunk.length)).toEqual([100, 50]);
  });
});
