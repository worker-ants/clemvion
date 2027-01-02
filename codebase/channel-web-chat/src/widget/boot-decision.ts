/**
 * 부팅 판정 — 임베드 설정을 받은 뒤 지금 대화와 저장 세션을 어떻게 할지 정하는 순수 함수(CLE-T-ERKZMS).
 *
 * 여기서는 정하기만 한다. 대화를 버리고 설정을 세우고 `cancel` 을 보내는 일은 호출부가 정한 순서대로 한다.
 * 규칙의 정본은 CLE-WEBCHAT-IDENTITY 「위젯 처리」다.
 */
import type { BootIdentity } from "@/lib/eia-types";
import { bootUserId, type EmbedCheck } from "./eia-session-helpers";

/**
 * 부팅 설정이 어디서 왔는가. 쿼리 폴백(`configFromQuery`)은 iframe src 쿼리라 `identity` 가 없다. 그 부팅은
 * 회원을 모르므로 회원 비교 · 고객 식별 차단은 `wc:boot` 만 한다(CLE-WEBCHAT-IDENTITY 「회원이 바뀔 때」).
 */
export type BootSource = "configFromQuery" | "wc:boot";

/** {@link decideBoot} 가 보는 것. 모두 임베드 설정 조회가 끝난 뒤에 읽은 값이어야 한다. */
export interface BootFacts {
  source: BootSource;
  embed: EmbedCheck;
  identity: BootIdentity | undefined;
  /** 이 iframe 안 대화의 회원 키. `undefined` 면 대화가 없고 `null` 이면 익명 대화다. */
  conversationUserId: string | null | undefined;
}

export type BootDecision =
  /** 임베드가 허용되지 않은 origin 이다. */
  | { kind: "block_origin" }
  /**
   * 고객 식별이 필수인데 회원이 없다(REQ-WCIDENT-033). `conversation` 은 막기 전에 남은 대화를 정리하는 방법이다.
   * - `none`: 대화가 없다.
   * - `close`: 회원은 그대로다(익명). 스트림 · 타이머만 닫고 `cancel` 은 보내지 않는다.
   * - `abandon`: 회원이 바뀌었다. 대화를 버리고 `cancel` 을 보낸다.
   */
  | { kind: "block_identity"; conversation: "none" | "close" | "abandon" }
  /** 설정을 적용한다. `memberChanged` 면 그 전에 이전 회원의 대화를 버린다(REQ-WCIDENT-030 · 031). */
  | { kind: "apply"; memberChanged: boolean };

export function decideBoot({ source, embed, identity, conversationUserId }: BootFacts): BootDecision {
  if (!embed.allowed) return { kind: "block_origin" };
  if (source !== "wc:boot") return { kind: "apply", memberChanged: false };
  const hasConversation = conversationUserId !== undefined;
  const memberChanged = hasConversation && conversationUserId !== bootUserId(identity);
  if (embed.identityRequired && !identity) {
    return {
      kind: "block_identity",
      conversation: memberChanged ? "abandon" : hasConversation ? "close" : "none",
    };
  }
  return { kind: "apply", memberChanged };
}

/**
 * 저장 세션을 어떻게 할지.
 * - `restore`: 같은 회원(익명끼리 포함)의 세션이다.
 * - `discard`: 다른 회원의 세션이다. 저장소를 비우고 저장 토큰으로 `cancel` 을 보낸다(REQ-WCIDENT-030).
 * - `leave`: 쿼리 폴백이라 회원을 모른다. 복원하지도 지우지도 않고 뒤이은 `wc:boot` 에 맡긴다.
 */
export function decideSavedSession(facts: {
  source: BootSource;
  savedUserId: string | null;
  userId: string | null;
}): "restore" | "discard" | "leave" {
  if (facts.savedUserId === facts.userId) return "restore";
  return facts.source === "wc:boot" ? "discard" : "leave";
}
