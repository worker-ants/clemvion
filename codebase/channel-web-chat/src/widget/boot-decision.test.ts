import { describe, expect, it } from "vitest";

import type { BootIdentity } from "@/lib/eia-types";
// 타입만 가져온다. 위젯 번들에는 SDK 코드가 들어가지 않는다.
import type { BootIdentity as SdkBootIdentity } from "../../../packages/web-chat-sdk/src/types";
import { decideBoot, decideSavedSession, type BootFacts } from "./boot-decision";

const member = (userId: string): BootIdentity => ({ userId, issuedAt: 1764720000, signature: "sig" });

/** 대화가 없는 익명 `wc:boot`. 시험마다 바뀌는 것만 덮어쓴다. */
const facts = (over: Partial<BootFacts> = {}): BootFacts => ({
  source: "wc:boot",
  embed: { allowed: true, identityRequired: false },
  identity: undefined,
  conversationUserId: undefined,
  ...over,
});
const required = { allowed: true, identityRequired: true };

describe("decideBoot — 임베드 설정을 받은 뒤 부팅을 어떻게 할지 정한다", () => {
  it.each<[string, Partial<BootFacts>, ReturnType<typeof decideBoot>]>([
    ["대화가 없으면 설정을 적용한다", {}, { kind: "apply", memberChanged: false }],
    [
      "같은 회원의 재전송은 대화를 유지한다",
      { identity: member("a"), conversationUserId: "a" },
      { kind: "apply", memberChanged: false },
    ],
    [
      "익명 대화에 익명으로 다시 부팅해도 유지한다",
      { conversationUserId: null },
      { kind: "apply", memberChanged: false },
    ],
    [
      "다른 회원이면 대화를 버린다",
      { identity: member("b"), conversationUserId: "a" },
      { kind: "apply", memberChanged: true },
    ],
    [
      "익명 대화에서 로그인하면 대화를 버린다",
      { identity: member("a"), conversationUserId: null },
      { kind: "apply", memberChanged: true },
    ],
    ["로그아웃하면 대화를 버린다", { conversationUserId: "a" }, { kind: "apply", memberChanged: true }],
    [
      "쿼리 폴백은 회원을 몰라 비교하지 않는다",
      { source: "configFromQuery", conversationUserId: "a" },
      { kind: "apply", memberChanged: false },
    ],
    [
      "쿼리 폴백은 고객 식별이 필수여도 막지 않는다",
      { source: "configFromQuery", embed: required },
      { kind: "apply", memberChanged: false },
    ],
    [
      "고객 식별이 필수여도 회원이 있으면 적용한다",
      { embed: required, identity: member("a") },
      { kind: "apply", memberChanged: false },
    ],
    [
      "고객 식별이 필수인데 회원이 없으면 막는다",
      { embed: required },
      { kind: "block_identity", conversation: "none" },
    ],
    [
      "막을 때 익명 대화가 남아 있으면 닫기만 한다",
      { embed: required, conversationUserId: null },
      { kind: "block_identity", conversation: "close" },
    ],
    [
      "막을 때 회원이 바뀌었으면 대화를 버린다",
      { embed: required, conversationUserId: "a" },
      { kind: "block_identity", conversation: "abandon" },
    ],
  ])("%s", (_name, over, expected) => {
    expect(decideBoot(facts(over))).toEqual(expected);
  });

  it("허용되지 않은 origin 은 회원과 상관없이 먼저 막는다", () => {
    for (const source of ["wc:boot", "configFromQuery"] as const)
      for (const conversationUserId of [undefined, null, "a"])
        expect(
          decideBoot(facts({ source, conversationUserId, embed: { allowed: false, identityRequired: true } })),
        ).toEqual({ kind: "block_origin" });
  });
});

describe("decideSavedSession — 저장 세션을 어떻게 할지 정한다", () => {
  it.each([
    ["같은 회원이면 복원한다", "wc:boot", "a", "a", "restore"],
    ["익명끼리도 복원한다", "wc:boot", null, null, "restore"],
    ["다른 회원이면 버린다", "wc:boot", "a", "b", "discard"],
    ["회원 세션에 익명으로 부팅하면 버린다", "wc:boot", "a", null, "discard"],
    ["쿼리 폴백도 익명 세션은 복원한다", "configFromQuery", null, null, "restore"],
    ["쿼리 폴백은 회원 세션을 건드리지 않는다", "configFromQuery", "a", null, "leave"],
  ] as const)("%s", (_name, source, savedUserId, userId, expected) => {
    expect(decideSavedSession({ source, savedUserId, userId })).toBe(expected);
  });
});

describe("BootIdentity 는 SDK 와 위젯에서 같은 모양이다", () => {
  it("한쪽에만 필드를 더하거나 타입을 바꾸면 타입 검사가 실패한다", () => {
    // 판정은 `pnpm typecheck` 가 한다. vitest 는 타입을 지우고 돌리므로 이 실행만으로는 어긋남을 잡지 못한다.
    type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
    const same: Same<BootIdentity, SdkBootIdentity> = true;
    expect(same).toBe(true);
  });
});
