"use client";

import { useCallback } from "react";
import { EiaClient } from "@/lib/eia-client";
import { clearSession, loadSession } from "@/lib/session-store";
import { decideBoot, decideSavedSession, type BootSource } from "./boot-decision";
import {
  bootUserId,
  cancelBestEffort,
  checkEmbed,
  decideAfterSeed,
  errMessage,
  type SessionRef,
} from "./eia-session-helpers";
import type { BootMessage } from "./host-bridge";
import type { Conversation } from "./use-conversation";
import type { EventStream } from "./use-event-stream";
import type { SessionCore } from "./use-session-core";
import type { BootAttempt, SessionGenerations } from "./use-session-generations";
import type { SessionTeardown } from "./use-session-teardown";
import type { StatusSeed } from "./use-status-seed";

interface BootConfigDeps {
  core: SessionCore;
  generations: SessionGenerations;
  teardown: SessionTeardown;
  statusSeed: StatusSeed;
  stream: EventStream;
  conversation: Conversation;
}

/**
 * 부팅 설정을 적용하고 저장된 대화를 복원한다. 판정은 `boot-decision.ts` 가 하고 이 훅은 정한 순서대로 실행한다.
 *
 * ## 부팅 시도 토큰(`BootAttempt`)은 공개 계약이 아니다
 *
 * 소유자에게는 `applyBootConfig(cfg, source)` 하나만 낸다. 시도 토큰은 이 함수 안에서 발급하고, 두 checkpoint 와
 * 실패 catch 의 stale 가드까지 같은 스코프에서 쓴다. 소유자(브리지 층)는 토큰으로 할 일이 없다. 토큰을
 * 내면 호출부가 축을 골라 재검증하게 되는데, 축을 잘못 고른 재검증이 이 파일군의 반복 결함이었다
 * (`cannotApplyConfig` 는 world 를 보지 않고 `isAttemptStale` 은 본다. `useSessionGenerations` JSDoc).
 * 토큰을 경계 안에 두니 `applyBootConfig` 의 catch 에도 같은 토큰으로 가드를 걸 수 있게 됐다.
 */
export function useBootConfig({ core, generations, teardown, statusSeed, stream, conversation }: BootConfigDeps) {
  const { dispatch, onConfigChange, isPanelOpen, clientRef, sessionRef, configRef } = core;
  const { beginBootAttempt, cannotApplyConfig, isAttemptStale } = generations;
  const { pendingResetRef, deferredStreamRef, scheduleRefresh, sessionEstablished } = teardown;
  const { seedWaitingFromStatus } = statusSeed;
  const { followSeed } = stream;
  const {
    conversationUserId,
    isIdentityBlocked,
    adoptRestoredSession,
    blockForIdentity,
    start,
    resetSessionRefs,
    abandonConversation,
    newChat,
  } = conversation;

  // 진행 중 execution 의 기전송 profile 은 소급 변경 불가(webhook payload 는 시작 1회) — boot profile 에
  // merge 해 **다음 시작(패널 open/새 대화)** payload 에만 반영(§3.2 / 2-sdk §5 updateProfile).
  const updateProfile = useCallback(
    (profile: Record<string, unknown>) => {
      const cfg = configRef.current;
      if (!cfg) return;
      const merged: BootMessage = { ...cfg, profile: { ...(cfg.profile ?? {}), ...profile } };
      configRef.current = merged;
      onConfigChange(merged);
    },
    [configRef, onConfigChange],
  );

  /**
   * config 확립 + 대기 중 리셋 소비 — **의도적으로 `async` 가 아니다.**
   *
   * 리셋 이행이 안전한 근거는 "이 구간에 await 이 하나도 없다" 는 것이다. config 를 세우고 플래그를
   * 소비하기까지 다른 콜백이 끼어들 수 없다. 이 구간에 `await` 을 하나 넣어도 전체 스위트는 통과하므로
   * 테스트로는 고정할 수 없다.
   *
   * **비-async 함수 안에는 `await` 을 쓸 수 없다** — 그래서 이 추출 자체가 불변식의 강제다. 테스트로
   * 고정할 수 없는 종류를 타입 검사가 대신 막는다. 주석으로만 적은 규율은 어겨도 테스트가 모르므로 가드는
   * 구조로 둔다.
   *
   * **`async` 를 붙이지 말 것.** 여기 비동기 작업이 필요해지면 그건 이 함수에 넣을 일이 아니라
   * 호출부(`applyConfig`)에서 **시도 토큰 재검증과 함께** 다뤄야 한다(`beginBootAttempt` JSDoc).
   *
   * @returns `"reset"` = 대기 중이던 리셋을 이행했다(호출부는 복원 분기를 건너뛴다) ·
   *   `"continue"` = 평소대로 진행.
   */
  const establishConfig = useCallback(
    (cfg: BootMessage): "reset" | "continue" => {
      configRef.current = cfg;
      onConfigChange(cfg);
      clientRef.current = new EiaClient({ apiBase: cfg.apiBase });
      // 부팅 중 host 가 요청한 리셋을 이제서야 **재생**한다 — 그때는 `cfg` 가 없어 `teardownSession`
      // 이 no-op 이었고 후행 `start()` 도 `!cfg` 로 no-op 이었다. 이 재생이 없으면 (a) 아래
      // `loadSession` 이 옛 세션을 복원해 **"새 대화" 요청이 조용히 무시**되거나, (b) 저장 세션이
      // 없을 땐 패널만 열린 채 **대화가 시작되지 않는다**. 이제 config 가 있으므로
      // `newChat()` 이 정상 경로(정리 → 저장소 삭제 → 세대 증가 → NEW_CHAT → start)를 전부 수행한다.
      if (pendingResetRef.current) {
        pendingResetRef.current = false;
        newChat();
        return "reset";
      }
      return "continue";
    },
    [clientRef, configRef, pendingResetRef, onConfigChange, newChat],
  );

  /**
   * 저장 세션을 이어받아 화면과 스트림을 되살린다. {@link applyConfig} 의 마지막 단계다.
   *
   * 첫 `await`(상태 조회) 앞까지는 호출부와 이어지는 동기 구간이다. 여기서 던진 것은 `applyBootConfig` 의 catch 가 받는다.
   */
  const restoreSavedSession = useCallback(
    async (saved: SessionRef, attempt: BootAttempt) => {
      adoptRestoredSession(saved);
      dispatch({ type: "RESTORED", executionId: saved.executionId });
      // 복원 시에도 현재 표면을 getStatus 로 시드 + SSE replay(lastEventId="0")로 누락분 보정.
      // **복원 대상이 이미 종료된 세션이면 seed 가 대화를 종료시킨다.** 그 경우 SSE 재오픈 · 토큰 갱신
      // 예약을 하면 (a) 무효화된 토큰으로 스트림을 열고 (b) refresh 성공 시 방금 `clearSession()` 한
      // storage 를 종료된 세션으로 되살린다. 그래서 seed 결과로 꼬리 블록을 정한다.
      const client = clientRef.current;
      if (!client) {
        // client 가 없으면 seed 도 스트림도 할 수 없다. `openStream` 이 `"no_client"` 를 돌려주는 갈래와 같게
        // 미룬 스트림 의사를 비우고 갱신 예약만 건다. seed 결과가 없으니 꼬리 판정(`SeedTailDecision`)을
        // 지어내지 않는다. 호출 전에 `establishConfig` 가 client 를 세우므로 오늘은 닿지 않는 방어 갈래다.
        deferredStreamRef.current = false;
        scheduleRefresh();
        return;
      }
      // seed 는 스트림 미열림 시에만 WAITING 을 그린다(`sessionEstablished()` 가드) → 경합하는
      // 다른 시도가 먼저 스트림을 열었으면 `"stale"` 로 되감기를 막는다.
      const tail = decideAfterSeed(await seedWaitingFromStatus(client, saved));
      if (tail === "abort") return;
      // checkpoint 2 — `openStream` 직전 boot+world 재검증. seed 의 `sessionEstablished()` 가드는
      // "다른 시도가 **이미 스트림을 열었나**" 만 보므로, 더 최신 재전송이 세대만 올리고 **아직
      // 스트림을 안 연** 좁은 창에선 이 attempt 가 openStream 으로 진입할 수 있다. 그걸 여기서
      // 막아 마지막 부팅이 스트림을 소유하게 한다(같은 세션이라 기능은 동일하나 소유권 정합).
      //
      // **이 checkpoint 뒤에는 동기 구간만 온다.** `applyBootConfig` 의 catch 가드가 같은 술어라서
      // 오늘은 그 가드가 아무것도 바꾸지 않는다. 이 뒤에 `await` 를 넣으면 그 가드가 처음으로
      // 일을 하게 되니 그 동작이 맞는지 함께 본다.
      if (isAttemptStale(attempt)) return;
      // **스트림 게이트는 `openStream` 안**이다(`start()` 와 같은 경로). checkpoint 2 는 boot 축이라
      // applyConfig 끼리의 겹침만 잡고 `start()` 와의 겹침은 못 잡는다. 두 seed 가 같은 flush 에서 통과한
      // 뒤 각자 openStream 을 부르는 이중 EventSource 생성은 그쪽이 막는다.
      // `start()` 와 같은 이유로 ref 를 읽는다(401 refresh 가 토큰을 교체한다).
      const live = sessionRef.current ?? saved;
      followSeed(live, tail);
    },
    [
      clientRef,
      deferredStreamRef,
      sessionRef,
      dispatch,
      adoptRestoredSession,
      seedWaitingFromStatus,
      isAttemptStale,
      followSeed,
      scheduleRefresh,
    ],
  );

  /**
   * 부팅 시도 하나의 본문. 시도 토큰은 {@link applyBootConfig} 가 발급해 넘긴다(catch 가드와 같은 토큰을 쓰려고).
   * `gen`(world 단독)을 일부러 스코프에 두지 않는다 — 여기서 `isStale(gen)` 은 컴파일되지 않는다
   * (축 누락 가드를 타입 검사가 막는다. `beginBootAttempt` JSDoc §근거).
   *
   * ## 고객 식별(CLE-WEBCHAT-IDENTITY 「위젯 처리」)
   *
   * 회원 비교와 고객 식별 차단은 `source === "wc:boot"` 일 때만 한다. 쿼리 폴백은 `identity` 를 모른다
   * ({@link BootSource}). 폴백은 회원 키가 있는 저장 세션을 복원하지도 지우지도 않고 뒤이은 `wc:boot` 에 맡긴다.
   * - 이 iframe 의 대화와 회원이 다르면 대화를 버린다({@link abandonConversation}). 패널이 열려 있으면 바로 새로 시작한다.
   * - `identityRequired` 인데 `identity` 가 없으면 `blocked` 로 둔다(REQ-WCIDENT-033).
   * - 저장 세션과 회원이 다르면 복원하지 않고 저장 토큰으로 best-effort `cancel` 을 보낸 뒤 저장소를 비운다(REQ-WCIDENT-030).
   * - 같은 회원이면 대화를 유지한다. 새 서명은 `establishConfig` 가 세운 설정에 들어가 다음 시작에 쓰인다(REQ-WCIDENT-031).
   */
  const applyConfig = useCallback(
    async (cfg: BootMessage, attempt: BootAttempt, source: BootSource) => {
      if (isIdentityBlocked()) return;
      // 임베드 soft 검증(CLE-WEBCHAT-SECURITY) — 렌더/시작 전에 호스트 origin 허용 여부 확인.
      // 같은 조회가 고객 식별 필수 여부(`identityRequired`)도 준다.
      const embed = await checkEmbed(cfg.apiBase, cfg.triggerEndpointPath);
      if (cannotApplyConfig(attempt)) return; // world 축은 여기서 보지 않는다(§근거: cannotApplyConfig).
      // 기다리는 사이 시작 요청이 고객 식별 거부를 받았을 수 있다.
      if (isIdentityBlocked()) return;
      // 회원 키는 조회가 끝난 지금 읽는다. 기다리는 사이 대화가 시작됐을 수 있다.
      const decision = decideBoot({
        source,
        embed,
        identity: cfg.identity,
        conversationUserId: conversationUserId(),
      });
      if (decision.kind === "block_origin") {
        dispatch({ type: "BLOCKED", reason: "origin_not_allowed" });
        return;
      }
      if (decision.kind === "block_identity") {
        if (decision.conversation === "abandon") abandonConversation();
        if (decision.conversation === "close") resetSessionRefs();
        // 대화가 없을 때 저장 세션은 그대로 둔다. 막힌 iframe 은 복원하지 않고, 다음 iframe 의 부팅이 회원을 비교해 정한다.
        blockForIdentity("identity_required");
        return;
      }
      // 대화는 설정을 세우기 전에 버린다. 버릴 대화의 저장소 키는 지금 설정(`configRef`)의 것이다.
      if (decision.memberChanged) abandonConversation();
      // config 확립 ~ 리셋 소비는 **동기 구간이어야 한다** — 비-async 함수로 추출해 컴파일러가
      // 강제한다(`establishConfig` JSDoc §근거). 리셋을 이행했으면 복원 분기는 의미가 없다
      // (방금 저장소를 지웠다).
      if (establishConfig(cfg) === "reset") return;
      if (decision.memberChanged) {
        // 새 회원의 설정으로 시작한다. 패널이 접혀 있으면 다음에 열 때 `open()` 이 시작한다.
        if (isPanelOpen()) void start();
        return;
      }
      // **재전송은 config 만 갱신한다 — 세션은 건드리지 않는다.**
      //
      // spec §3(재전송) 은 재전송을 "boot config(외형·콘텐츠) 갱신" 이라 정한다. 재전송마다 복원 분기를
      // 다시 타면 **대화가 살아있는 중에도** `RESTORED` 로 `phase` 가 `streaming` 으로 돌아가고
      // `getStatus`·`openStream`·`scheduleRefresh` 가 다시 돈다. 그러면 입력창이 사라졌다가 seed 응답 뒤
      // 돌아온다. 관리자 라이브 미리보기는 외형 폼 변경마다 **디바운스 없이** 재전송하므로 키 입력마다
      // 이 flicker 가 난다.
      //
      // `cfg.apiBase` 를 넘겨 **발급 origin 이 현재와 같은 세션만** 복원한다. 재전송이
      // apiBase 를 바꿨다면 저장 세션은 옛 origin 의 것이므로 `loadSession` 이 폐기하고
      // null 을 반환 → 아래 분기가 새 세션 시작으로 흐른다(옛 토큰 미전송).
      const saved = sessionEstablished() ? null : loadSession(cfg.triggerEndpointPath, cfg.apiBase);
      if (!saved) return;
      const savedAction = decideSavedSession({
        source,
        savedUserId: saved.userId,
        userId: bootUserId(cfg.identity),
      });
      if (savedAction === "discard") {
        // `loadSession` 이 발급 origin 이 같은 세션만 돌려주므로 저장 토큰은 지금 `apiBase` 로만 간다.
        clearSession(cfg.triggerEndpointPath);
        const client = clientRef.current;
        if (client) cancelBestEffort(client, saved, "identity_changed");
      }
      if (savedAction === "restore") await restoreSavedSession(saved, attempt);
    },
    [
      clientRef,
      isPanelOpen,
      dispatch,
      conversationUserId,
      isIdentityBlocked,
      cannotApplyConfig,
      establishConfig,
      sessionEstablished,
      restoreSavedSession,
      abandonConversation,
      resetSessionRefs,
      blockForIdentity,
      start,
    ],
  );

  /**
   * `wc:boot`(또는 쿼리 폴백) config 로 부팅을 시도한다. 소유자(`useWidget` 의 브리지)가 부르는 유일한 부팅 진입점이다.
   *
   * 필수 설정이 비면 적용하지 않는다. 닿는 경로는 `wc:boot` 병합 뒤 둘 중 하나가 빈 경우뿐이다
   * (쿼리 폴백은 두 값이 다 있을 때만 여기로 온다). host 가 값을 보내지 않았거나 `apiBase` 가 스킴
   * 검증에서 거절된 경우라 빠진 필드를 `console.warn` 으로 남긴다. 자매 분기의 `BLOCKED` 는 호스트 `show` 로
   * 풀리지 않는 차단(REQ-WCWIDGET-045)이라 여기서는 쓰지 않는다. 쓰면 REQ-WCSEC-028(그 필드만 버리고
   * 부팅은 계속한다)을 어기고 뒤이어 오는 올바른 `wc:boot` 재전송까지 막는다(CLE-T-6AFCCP).
   * 이 조기 return 은 부팅 시도로 치지 않아 시도 세대를 올리지 않는다(`bootGenRef` JSDoc).
   *
   * 부팅 시도 개시 — 이 호출이 앞선 시도를 대체한다(§3(재전송) "마지막 wc:boot 적용"). 반환 토큰이
   * 세계 무효화·시도 대체 두 축을 함께 들고 있어, 본문의 두 await 뒤 재검증이 한 번씩이면 된다.
   *
   * **실패를 반드시 받는다.** 그냥 띄우면 본문의 throw(예: `openStream` 의 동기 실패)가 **unhandled
   * rejection** 이 되고 브라우저 기본 로거가 메시지를 그대로 찍는다. 그 메시지엔 **토큰이 실린 SSE URL** 이
   * 들어 있어 애플리케이션 레벨 redaction 이 개입할 자리가 없다.
   * 호출부가 둘(bridge boot · 직접 로드 폴백)이라 이 함수 하나로 묶었다. `source` 로 어느 쪽인지 받는다.
   * 쿼리 폴백은 회원을 모르므로 회원 비교 · 고객 식별 차단을 하지 않는다({@link BootSource}).
   */
  const applyBootConfig = useCallback(
    (cfg: BootMessage, source: BootSource) => {
      if (!cfg.apiBase || !cfg.triggerEndpointPath) {
        const missing = (["apiBase", "triggerEndpointPath"] as const).filter((k) => !cfg[k]);
        console.warn("[widget] applyConfig: 필수 설정이 없어 부팅 설정을 적용하지 않습니다:", missing.join(", "));
        return;
      }
      const attempt = beginBootAttempt();
      void applyConfig(cfg, attempt, source).catch((e: unknown) => {
        // **stale 가드** — `start()`/`sendCommand` 의 catch 가 `isStale(gen)` 부터 묻는 것과 대칭이다. 대체되거나
        // 세계가 바뀐 시도의 실패로 최신 시도 · 새 대화의 phase 를 `ERROR` 로 덮지 않는다.
        //
        // **오늘은 이 가드가 동작을 바꾸지 않는다(정적 추적).** 본문의 `await` 는 모두 자체 try/catch ·
        // 반환값으로 닫혀 있어 여기까지 던지지 않는다. 실제로 던지는 곳은 `openStream` 의 EventSource 동기
        // 실패 하나이고, 그 자리는 checkpoint 2(`isAttemptStale(attempt)`, 이 가드와 같은 술어) 바로 뒤
        // **동기 구간**이다. 그 사이에 세계가 바뀔 창이 없으니 여기서 술어는 늘 거짓이다. checkpoint 2
        // 뒤에 `await` 를 넣는 변경이 생기면 그때부터 이 가드가 일한다.
        if (isAttemptStale(attempt)) return;
        // **`errMessage()` 를 통과시킨다 — 직접 warn 하지 않는다.** CLE-WEBCHAT-SECURITY(표 "에러 메시지 노출") 이 그
        // 함수를 "에러 문구 정책의 코드 SoT" 로 지목한다(진단 원문은 console 로만, UI 는 일반화
        // 문구). 여기서 우회하면 그 정책이 이 경로에만 적용되지 않는다.
        //
        // **그리고 상태 전이를 반드시 한다.** 복원 분기는 `RESTORED`(phase→`streaming`)를 먼저
        // dispatch한 뒤 `openStream` 을 부르므로, 여기서 삼키기만 하면 **스피너에 영구 고착**된다.
        // `start()` 도 같은 자리에서 `ERROR` 를 낸다.
        dispatch({ type: "ERROR", message: errMessage(e) });
      });
    },
    [dispatch, beginBootAttempt, applyConfig, isAttemptStale],
  );

  return {
    updateProfile,
    applyBootConfig,
  };
}
