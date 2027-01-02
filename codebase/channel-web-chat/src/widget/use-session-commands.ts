"use client";

import { useCallback, useRef } from "react";
import { pendingAiFormOf } from "@/lib/ai-form";
import { classifyCommandError, validationFieldErrors, type EiaClient } from "@/lib/eia-client";
import type { InteractCommand } from "@/lib/eia-types";
import {
  buildSopCardFormData,
  sopCardKey,
  type SopCardDecision,
  type SopPendingConfirmation,
} from "@/lib/sop-prompts";
import { isTextInputSurface, type CommandOrigin, type PendingInteraction, type WidgetPhase } from "@/lib/widget-state";
import { redactedMessage, type SessionRef } from "./eia-session-helpers";
import { usePendingMessageQueue } from "./use-pending-message-queue";
import type { SessionCore } from "./use-session-core";
import type { SessionGenerations } from "./use-session-generations";
import type { SessionTeardown } from "./use-session-teardown";
import type { StatusSeed } from "./use-status-seed";

interface SessionCommandsDeps {
  core: SessionCore;
  generations: SessionGenerations;
  teardown: SessionTeardown;
  statusSeed: StatusSeed;
  phase: WidgetPhase;
  pending: PendingInteraction | null;
}

/** 방문자의 입력(메시지 · 버튼 · 폼 · SOP 카드)을 명령으로 보내고 실패를 화면에 반영한다. */
export function useSessionCommands({
  core,
  generations,
  teardown,
  statusSeed,
  phase,
  pending,
}: SessionCommandsDeps) {
  const { dispatch, clientRef, sessionRef } = core;
  const { worldGen, isStale } = generations;
  const { finalizeEnded } = teardown;
  const { commandSeqRef, recoverFromExpiredToken, resyncSurfaceFromStatus } = statusSeed;
  /**
   * 사용자 메시지 전송 순번. `sendUserMessage` 가 `localId`(`m1`, `m2`, …)를 만든다. `USER_MESSAGE` 와 그 명령의
   * `COMMAND_FAILED` 를 묶는 값이라 위젯 인스턴스 안에서만 겹치지 않으면 된다. 그래서 모듈 전역이 아니라
   * 이 훅의 ref 에 둔다(CLE-T-9FTSZW).
   */
  const localIdSeqRef = useRef(0);

  /**
   * 명령 실패를 화면에 반영한다. 필드 문구는 Form 제출에만 붙인다(REQ-WCWIDGET-041).
   * SOP 카드 응답은 그릴 필드 칸이 없어 필드 문구 대신 일반 실패 안내를 보이고 그 카드의 버튼을 다시 켠다.
   */
  const reportCommandFailure = useCallback(
    (command: InteractCommand, err: unknown, origin: CommandOrigin | undefined) => {
      dispatch({
        type: "COMMAND_FAILED",
        command: command.command,
        fieldErrors: command.command === "submit_form" && !origin?.cardKey ? validationFieldErrors(err) : undefined,
        origin,
      });
    },
    [dispatch],
  );

  /**
   * 명령 `409` 뒤 표면을 상태 조회 스냅샷으로 다시 맞춘다. 스트림이 열려 있어도 다시 그린다(REQ-WCSESS-034).
   * 갱신으로 세션이 바뀌었을 수 있어 지금 세션을 쓴다.
   */
  const resyncAfterConflict = useCallback(
    (client: EiaClient, session: SessionRef) => {
      void resyncSurfaceFromStatus(client, sessionRef.current ?? session, { keepCommandFeedback: true });
    },
    [sessionRef, resyncSurfaceFromStatus],
  );

  /**
   * 명령 실패를 갈래(`classifyCommandError`)별로 처리한다. 갈래별 동작은 {@link sendCommand} JSDoc 표가 정본이다.
   *
   * **staleness 가드가 먼저다.** 명령이 뜬 사이 세계가 바뀌었으면(종료·새 대화·대화 종료·언마운트) 옛 세션의
   * 지연 실패로 살아 있는 새 세션을 종료시키거나 안내를 띄우면 안 된다.
   */
  const handleCommandError = useCallback(
    async (
      err: unknown,
      ctx: { command: InteractCommand; origin?: CommandOrigin; client: EiaClient; session: SessionRef; gen: number },
    ) => {
      if (isStale(ctx.gen)) return;
      const kind = classifyCommandError(err);
      if (kind === "gone") {
        // `finalizeEnded` 경유 — SSE terminal 로 이미 종료된 뒤 in-flight 명령이 410 을 받으면
        // host 가 같은 종료를 두 번 통지받으므로 `endedRef` 1회 가드를 공유한다.
        finalizeEnded("gone");
        return;
      }
      // 서버 원문은 콘솔에만 남긴다. 화면에는 catalog 문구만 보인다(REQ-WCSEC-026).
      console.warn("[widget] command failed:", redactedMessage(err));
      if (kind === "unauthorized") {
        const outcome = await recoverFromExpiredToken(ctx.client, ctx.session, ctx.gen);
        // `ended` 는 갱신이 거부돼 그 안에서 종료로 확정했고 `stale` 은 그 사이 세계가 바뀌었다.
        if (outcome === "ended" || outcome === "stale" || isStale(ctx.gen)) return;
      }
      reportCommandFailure(ctx.command, err, ctx.origin);
      if (kind === "conflict") resyncAfterConflict(ctx.client, ctx.session);
    },
    [finalizeEnded, isStale, recoverFromExpiredToken, reportCommandFailure, resyncAfterConflict],
  );

  /**
   * 입력·선택·제출 명령(`interact`)을 보낸다. 실패는 종료가 확정될 때만 종료로 간다
   * (CLE-WEBCHAT-WIDGET 「명령 실패」, CLE-WEBCHAT-SESSION REQ-WCSESS-037~040).
   *
   * | 갈래 | 처리 |
   * | --- | --- |
   * | `gone`(410) | 종료 확정(`finalizeEnded("gone")`) |
   * | `unauthorized`(401) | 주기 갱신과 같은 진입점으로 한 번 갱신한다(`recoverFromExpiredToken`). 갱신이 `401`·`410` 으로 거부되면 그 안에서 종료로 확정한다. 성공하거나 네트워크 · 5xx 로 실패하면 `COMMAND_FAILED`. 명령은 다시 보내지 않는다 |
   * | `conflict`(409) | `COMMAND_FAILED` 뒤 상태 조회 스냅샷으로 표면을 다시 맞춘다(REQ-WCWIDGET-055) |
   * | `other`(400 · 429 · 5xx · 네트워크) | `COMMAND_FAILED` |
   *
   * **410 이 아닌 실패에서는 위젯 세션과 SSE 를 지우지 않는다.** 지우면 일시적 실패 뒤 새로고침에서 살아 있는
   * 대화를 잃는다. 경위는 CLE-T-79PFHB 와 이 함수를 옮긴 커밋(CLE-T-9FTSZW) 메시지에 있다.
   *
   * 보낼 때마다 `commandSeqRef` 를 올린다. 재동기화 조회가 뜬 사이 명령을 보냈으면 그 스냅샷으로 대기 표면을
   * 그리지 않는다(CLE-T-GYRSVK).
   *
   * `origin` 은 이 명령을 보낸 화면 요소다. 메시지면 낙관적 말풍선의 `localId`, SOP 카드 응답이면 그 카드의
   * `cardKey` 를 싣는다. 실패하면 그대로 `COMMAND_FAILED` 에 실려 리듀서가 그 요소만 되돌린다. 버튼 · Form 은
   * 되돌릴 요소가 없어 넘기지 않는다. AI 가 띄운 폼이면 `formKey` 를 싣는다.
   */
  const sendCommand = useCallback(
    async (command: InteractCommand, origin?: CommandOrigin) => {
      const session = sessionRef.current;
      const client = clientRef.current;
      if (!session || !client) return;
      const gen = worldGen.current;
      commandSeqRef.current += 1;
      dispatch({ type: "COMMAND_SENT" });
      try {
        await client.interact(session.endpoints, session.token, command);
      } catch (e) {
        await handleCommandError(e, { command, origin, client, session, gen });
      }
    },
    [clientRef, commandSeqRef, sessionRef, dispatch, handleCommandError, worldGen],
  );

  /**
   * 사용자 메시지를 보낸다. **낙관적 말풍선(`USER_MESSAGE`)과 `submit_message` 명령을 같은 `localId` 로 짝짓는
   * 유일한 자리다.** 즉시 전송(`submitMessage`)과 큐 flush(`usePendingMessageQueue`)가 둘 다 이 함수를 쓴다.
   * 전송이 실패하면 리듀서가 이 `localId` 로 자기 말풍선만 되돌린다(REQ-WCWIDGET-054).
   */
  const sendUserMessage = useCallback(
    (text: string, nodeId?: string) => {
      localIdSeqRef.current += 1;
      const localId = `m${localIdSeqRef.current}`;
      dispatch({ type: "USER_MESSAGE", text, localId });
      void sendCommand({ command: "submit_message", nodeId, message: text }, { localId });
    },
    [dispatch, sendCommand],
  );

  // C1(§R6) 보류 메시지 큐 — booting/streaming 중 텍스트를 보관했다가 awaiting_user_message 진입 시 flush.
  // 큐·flush effect·buttons/form 폐기는 usePendingMessageQueue 캡슐화(§B).
  const { enqueue, clearQueue } = usePendingMessageQueue({
    phase,
    pending,
    sessionRef,
    sendUserMessage,
  });

  const submitMessage = useCallback(
    (text: string) => {
      // eager 시작(§R6) — execution 은 open 시 이미 시작됨. 첫 메시지도 일반 submit_message.
      // 세션 준비 + awaiting_user_message + ai_conversation 표면이면 즉시 전송.
      // 아직 booting/streaming 중이면(런처 버블·패널 suggestions 탭 race) 큐에 보관 — flush effect 가 처리(C1).
      if (sessionRef.current && phase === "awaiting_user_message" && isTextInputSurface(pending)) {
        sendUserMessage(text, pending?.nodeId);
      } else {
        // 큐(최신 1건) — booting/streaming 중 도착한 텍스트. flush effect 가 ai_conversation waiting 시 전송.
        enqueue(text);
      }
    },
    [sessionRef, sendUserMessage, phase, pending, enqueue],
  );

  const pendingNodeId = pending?.nodeId;
  const clickButton = useCallback(
    (buttonId: string) => {
      void sendCommand({ command: "click_button", nodeId: pendingNodeId, buttonId });
    },
    [sendCommand, pendingNodeId],
  );

  const aiFormKey = pendingAiFormOf(pending)?.key;
  /**
   * 폼 제출. Form 노드의 폼과 AI 가 띄운 폼이 함께 쓴다. AI 폼은 제출하면 응답을 기다리는 상태로 바꾼다
   * (`AI_FORM_SENT`). 서버가 접수 이벤트를 내지 않아 그대로 두면 같은 폼을 두 번 낼 수 있다. 카드 응답과 같은
   * 이유로 세션 · 클라이언트가 있을 때만 바꾼다.
   */
  const submitForm = useCallback(
    (data: Record<string, unknown>) => {
      if (!sessionRef.current || !clientRef.current) return;
      if (aiFormKey !== undefined) dispatch({ type: "AI_FORM_SENT", formKey: aiFormKey });
      void sendCommand(
        { command: "submit_form", nodeId: pendingNodeId, data },
        aiFormKey === undefined ? undefined : { formKey: aiFormKey },
      );
    },
    [clientRef, sessionRef, dispatch, sendCommand, pendingNodeId, aiFormKey],
  );

  /**
   * SOP 확인 카드 응답. EIA `submit_form` 의 `data`(WS 의 `formData`)에 누른 카드의 키 셋과 결정을 싣는다
   * (CLE-WEBCHAT-ARCH 「SOP 확인 카드와 선택지」). phase 는 바꾸지 않는다. 카드가 떠 있어도 입력창은 열려 있고
   * 다음 대기 표면이 올 때까지 그 카드의 버튼만 끈다. 서버가 남기는 `ai_user` 항목(누른 버튼 문구)이 thread 로
   * 오므로 낙관적 말풍선은 그리지 않는다.
   *
   * 버튼을 끄기 전에 `sendCommand` 와 같은 조건(세션 · 클라이언트)을 본다. 보내지 못할 응답으로 버튼만 꺼지면
   * 다음 대기 표면이 오지 않아 꺼진 채 남는다.
   */
  const respondToSopCard = useCallback(
    (card: SopPendingConfirmation, decision: SopCardDecision, changes?: Record<string, unknown>) => {
      if (!sessionRef.current || !clientRef.current) return;
      const cardKey = sopCardKey(card);
      dispatch({ type: "SOP_CARD_SENT", cardKey });
      void sendCommand(
        {
          command: "submit_form",
          nodeId: pendingNodeId,
          data: buildSopCardFormData(card, decision, changes),
        },
        { cardKey },
      );
    },
    [clientRef, sessionRef, dispatch, sendCommand, pendingNodeId],
  );

  return {
    sendCommand,
    sendUserMessage,
    clearQueue,
    submitMessage,
    clickButton,
    submitForm,
    respondToSopCard,
  };
}
