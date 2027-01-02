"use client";

import { useEffect, useRef, useState } from "react";
import {
  isActiveConversationPhase,
  isTextInputSurface,
  type WidgetState,
} from "@/lib/widget-state";
import { pendingAiFormOf } from "@/lib/ai-form";
import { classifyPresentation } from "@/lib/presentation";
import type { DisplayMessage } from "@/lib/conversation";
import type { BootMessage } from "../host-bridge";
import { useTranslation, type WidgetTranslationKey } from "@/lib/i18n";
import { Composer } from "./composer";
import { DynamicForm } from "./dynamic-form";
import { PresentationList } from "./presentations";
import { SopPrompts, type SopCardRespond } from "./sop-card";

interface PanelActions {
  close: () => void;
  submitMessage: (text: string) => void;
  clickButton: (buttonId: string) => void;
  submitForm: (data: Record<string, unknown>) => void;
  /** SOP 확인 카드 응답(`submit_form`). */
  respondToSopCard: SopCardRespond;
  newChat: () => void;
  endConversation: () => void;
}

interface PanelProps {
  state: WidgetState;
  config: BootMessage;
  actions: PanelActions;
}

type ConfirmKind = "new" | "end";

/** 세션 컨트롤 확인바 문구 키·확정 라벨 키·실행 액션을 한 곳에서 조회(3중 분기 중복 제거). 문구는 렌더 시 t() 로 지역화. */
const CONFIRM_COPY: Record<
  ConfirmKind,
  { messageKey: WidgetTranslationKey; confirmLabelKey: WidgetTranslationKey; action: (a: PanelActions) => void }
> = {
  new: {
    messageKey: "confirm.newPrompt",
    confirmLabelKey: "confirm.newYes",
    action: (a) => a.newChat(),
  },
  end: {
    messageKey: "confirm.endPrompt",
    confirmLabelKey: "header.endChat",
    action: (a) => a.endConversation(),
  },
};

interface ButtonDef {
  id?: string;
  buttonId?: string;
  label?: string;
}

function buttonsOf(config: Record<string, unknown> | undefined): ButtonDef[] {
  const raw = config?.buttons as unknown;
  return Array.isArray(raw) ? (raw as ButtonDef[]) : [];
}

/**
 * 그릴 것이 있는 메시지인지. AI 가 글 없이 폼만 띄운 턴의 메시지에는 폼 표시물만 있고, 폼은 말풍선이 아니라
 * 대기 표면에 그리므로 빈 말풍선이 남는다.
 */
function hasBubble({ text, presentations }: DisplayMessage): boolean {
  return text !== "" || !presentations || presentations.some((p) => classifyPresentation(p) !== null);
}

export function Panel({ state, config, actions }: PanelProps) {
  const t = useTranslation();
  const { messages, pending, phase, error, unavailable, commandFailed, fieldErrors, composerDraft, sopCardsSent, sopWaitGen, aiFormSent } = state;
  const aiForm = pendingAiFormOf(pending);
  const isEnded = phase === "ended";
  const fresh = messages.length === 0;
  const welcomeSuggestions = config.welcome?.suggestions ?? config.launcher?.suggestions ?? [];
  // 헤더 세션 컨트롤 노출 — 진행 중 대화에서만(대화 없음·ended 는 CTA/신규 시작으로 충분, §3.1).
  const showSessionControls = isActiveConversationPhase(phase);
  // 새 대화/종료 실행 전 가벼운 확인(2단계) — 진행 중 대화·히스토리 유실 오조작 방지(§3.1).
  const [confirming, setConfirming] = useState<ConfirmKind | null>(null);

  // 실패 안내는 본문 맨 아래에 뜬다. 긴 폼을 제출하다 실패하면 화면 밖이라 안내가 보이는 자리로 옮긴다.
  const commandFailedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (commandFailed) commandFailedRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [commandFailed]);

  return (
    <section className="wc-panel" aria-label={t("panel.ariaLabel")}>
      <header className="wc-panel-header">
        <span className="wc-panel-title">{config.headerTitle ?? t("header.defaultTitle")}</span>
        <div className="wc-panel-actions">
          {showSessionControls && (
            <>
              <button
                type="button"
                className="wc-panel-action"
                onClick={() => setConfirming("new")}
              >
                {t("header.newChat")}
              </button>
              <button
                type="button"
                className="wc-panel-action"
                onClick={() => setConfirming("end")}
              >
                {t("header.endChat")}
              </button>
            </>
          )}
          <button type="button" className="wc-panel-close" aria-label={t("header.close")} onClick={actions.close}>
            ✕
          </button>
        </div>
      </header>

      <div className="wc-panel-body">
        {confirming && (
          <div className="wc-confirm" role="alertdialog" aria-label={t("confirm.ariaLabel")}>
            <span>{t(CONFIRM_COPY[confirming].messageKey)}</span>
            <div className="wc-confirm-actions">
              <button
                type="button"
                className="wc-confirm-yes"
                // 헤더 컨트롤과 접근성 이름을 분리(confirm 확정 버튼) — 동명 버튼 getByRole 구분 가능.
                aria-label={t("confirm.yesAria", { label: t(CONFIRM_COPY[confirming].confirmLabelKey) })}
                onClick={() => {
                  CONFIRM_COPY[confirming].action(actions);
                  setConfirming(null);
                }}
              >
                {t(CONFIRM_COPY[confirming].confirmLabelKey)}
              </button>
              <button
                type="button"
                className="wc-confirm-no"
                aria-label={t("confirm.noAria")}
                onClick={() => setConfirming(null)}
              >
                {t("confirm.no")}
              </button>
            </div>
          </div>
        )}

        {config.welcome?.text && (
          <div className="wc-bubble-msg wc-assistant">{config.welcome.text}</div>
        )}

        <ul className="wc-messages">
          {messages.map(
            (m, i) =>
              hasBubble(m) && (
                <li key={i} className={`wc-bubble-msg wc-${m.role}`} data-source={m.source}>
                  {m.text}
                  {m.presentations && (
                    <PresentationList presentations={m.presentations} onButton={actions.clickButton} />
                  )}
                </li>
              ),
          )}
        </ul>

        {/* SOP 확인 카드 · 선택지 — 마지막 응답 아래. 텍스트 입력 표면(ai_conversation)의 conversationConfig 에
            실린다. 카드가 떠 있어도 입력창은 열어 둔다(CLE-WEBCHAT-ARCH 「SOP 확인 카드와 선택지」). */}
        {pending && isTextInputSurface(pending) && (
          <SopPrompts
            config={pending.config}
            sentCards={sopCardsSent}
            generation={sopWaitGen}
            onRespond={actions.respondToSopCard}
            onChoose={actions.submitMessage}
          />
        )}

        {/* AI 가 띄운 폼. 폼 대신 글로 답해도 되므로 입력창을 열어 둔다(CLE-NODE-PRES-COMMON-TOOLS). key 가 폼마다
            달라(도구 호출 ID 가 있을 때) 다음 폼에 앞 폼에 쓴 값이 남지 않고, 같은 폼이 이어지는 동안은 쓰던 값이 남는다.
            글을 보내 폼이 사라졌다가 전송 실패로 돌아오면 새로 그려서 값이 비어 있다. */}
        {aiForm && (
          <DynamicForm
            key={aiForm.key}
            config={aiForm.config}
            fieldErrors={fieldErrors}
            disabled={aiFormSent !== undefined}
            onSubmit={actions.submitForm}
          />
        )}

        {pending?.type === "buttons" && (
          <div className="wc-quick-actions" role="group" aria-label={t("group.choices")}>
            {buttonsOf(pending.config).map((b, i) => {
              const id = b.buttonId ?? b.id ?? "";
              return (
                <button key={id || i} type="button" className="wc-action" onClick={() => actions.clickButton(id)}>
                  {b.label ?? id}
                </button>
              );
            })}
          </div>
        )}

        {/* key 가 노드마다 달라 Form 노드가 잇따라 와도 앞 폼에 쓴 값이 남지 않는다. */}
        {pending?.type === "form" && (
          <DynamicForm
            key={pending.nodeId}
            config={pending.config}
            fieldErrors={fieldErrors}
            onSubmit={actions.submitForm}
          />
        )}

        {fresh && welcomeSuggestions.length > 0 && (
          // W1: booting/streaming 중 탭 시 race 로 메시지 유실 방지 — 큐(C1)가 흡수하므로 버튼은 항상 클릭 가능.
          // Composer 와 달리 여기서는 비활성 처리가 아니라 큐에 위임(submitMessage 내부가 큐로 분기).
          <div className="wc-suggestions" aria-label={t("group.suggestions")}>
            {welcomeSuggestions.map((s, i) => (
              <button key={i} type="button" className="wc-suggestion" onClick={() => actions.submitMessage(s)}>
                {s}
              </button>
            ))}
          </div>
        )}

        {/* 렌더되는 에러는 ERROR 경로뿐이고 문구는 catalog 두 가지다. BLOCKED 코드는 blocked phase 라 보이지 않는다. */}
        {error && (
          <div className="wc-error" role="alert">
            {t(unavailable ? "error.unavailable" : "error.generic")}
          </div>
        )}
        {/* 명령 실패는 대화를 끝내지 않는다 — 같은 표면에서 다시 보낸다(REQ-WCWIDGET-053). 서버 원문은 보이지 않는다. */}
        {commandFailed && !isEnded && (
          <div ref={commandFailedRef} className="wc-error" role="alert">
            {t("error.commandFailed")}
          </div>
        )}

        {isEnded && (
          <div className="wc-ended">
            <p>{t("ended.text")}</p>
            <button type="button" className="wc-newchat" onClick={actions.newChat}>
              {t("confirm.newYes")}
            </button>
          </div>
        )}
      </div>

      {!isEnded && (
        // eager 시작(§R6): execution 이 첫 입력 대기(awaiting_user_message)에 들어왔을 때만 자유 텍스트 입력 활성.
        // booting/streaming(AI 처리 중) 또는 buttons/form 표면일 때는 비활성 — 사용자는 선택/제출로 응답.
        // AI 처리(booting/streaming) 중엔 전송 버튼에 스피너로 "응답 중" 표시 — 흐린 비활성이 고장처럼 보이던 문제 해소.
        <Composer
          loading={phase === "booting" || phase === "streaming"}
          disabled={phase !== "awaiting_user_message" || !isTextInputSurface(pending)}
          draft={composerDraft}
          onSend={actions.submitMessage}
        />
      )}

      {config.disclaimer && <footer className="wc-disclaimer">{config.disclaimer}</footer>}
    </section>
  );
}
