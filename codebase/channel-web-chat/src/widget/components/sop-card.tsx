"use client";

// SOP 에이전트 노드의 확인 카드 · 선택지(CLE-WEBCHAT-ARCH 「SOP 확인 카드와 선택지」).
// 카드 문구(절차 이름 · 요약 · 값 이름 · 값)는 노드가 만든 그대로 보이고 버튼 · 표시만 locale 을 따른다.

import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import {
  formatSopValue,
  parseEditedSopValue,
  sopCardKey,
  sopChoicesOf,
  sopConfirmationsOf,
  type SopCardDecision,
  type SopPendingConfirmation,
} from "@/lib/sop-prompts";

export type SopCardRespond = (
  card: SopPendingConfirmation,
  decision: SopCardDecision,
  changes?: Record<string, unknown>,
) => void;

interface SopPromptsProps {
  /** 대기 표면의 `conversationConfig`. */
  config: Record<string, unknown> | undefined;
  /** 응답을 보낸 카드 키. 그 카드의 버튼을 끈다. */
  sentCards?: readonly string[];
  /** 대기 표면 세대(`state.sopWaitGen`). 세대가 바뀌면 같은 카드도 처음 상태로 다시 그린다. */
  generation?: number;
  onRespond: SopCardRespond;
  /** 선택지 문구를 보통 메시지로 보낸다. */
  onChoose: (label: string) => void;
}

/**
 * 대기 표면의 카드와 선택지를 받은 순서대로 그린다. 카드가 먼저다. 둘 다 없으면 아무것도 그리지 않는다.
 *
 * React key 에는 순번을 함께 넣는다. 카드 키 · 요청 건 ID · 절차 ID · 값 이름은 서버가 정한 값이라 겹칠 수 있다.
 * 한 세대 안에서는 대기 표면이 바뀌지 않아 순번이 같은 항목을 가리킨다.
 */
export function SopPrompts({ config, sentCards, generation = 0, onRespond, onChoose }: SopPromptsProps) {
  const t = useTranslation();
  const cards = sopConfirmationsOf(config);
  const choices = sopChoicesOf(config);
  if (cards.length === 0 && choices.length === 0) return null;

  return (
    <>
      {cards.map((card, i) => {
        const key = sopCardKey(card);
        return (
          <SopCard
            key={`${generation}:${i}:${key}`}
            card={card}
            sent={sentCards?.includes(key) ?? false}
            onRespond={(...response) => onRespond(card, ...response)}
          />
        );
      })}
      {choices.map((choice, i) => (
        <div key={`${i}:${choice.caseId}`} className="wc-quick-actions" role="group" aria-label={t("group.choices")}>
          {choice.options.map((o, j) => (
            <button key={`${j}:${o.procedureId}`} type="button" className="wc-action" onClick={() => onChoose(o.label)}>
              {o.label}
            </button>
          ))}
        </div>
      ))}
    </>
  );
}

interface SopCardProps {
  card: SopPendingConfirmation;
  /** 응답을 보냈다. 다음 대기 표면이 올 때까지 버튼과 입력칸을 끈다. */
  sent: boolean;
  onRespond: (decision: SopCardDecision, changes?: Record<string, unknown>) => void;
}

/**
 * 확인 카드 하나. 카드가 받는 응답(`allowedDecisions`)의 버튼만 그린다. 승인을 기다리는 카드에는 「취소」만 남는다.
 * 「수정」은 `editable` 값만 그 자리에서 입력칸으로 바꾼다.
 */
function SopCard({ card, sent, onRespond }: SopCardProps) {
  const t = useTranslation();
  // null 이면 카드 보기, 객체면 수정 중(값 이름 → 입력칸 글).
  const [openDrafts, setDrafts] = useState<Record<string, string> | null>(null);
  const allows = (decision: SopCardDecision) => card.allowedDecisions.includes(decision);
  // 수정을 받지 않는 카드는 고치던 글이 남아 있어도 입력칸을 열지 않는다.
  const drafts = allows("modify") ? openDrafts : null;
  const editableValues = card.values.filter((v) => v.editable);
  const editing = drafts !== null;

  // 프로토타입 없는 객체다. 값 이름이 `__proto__` 여도 대입이 프로토타입을 바꾸지 않고 고친 값으로 남는다.
  const changes: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  if (drafts) {
    for (const v of editableValues) {
      const text = drafts[v.name];
      if (text !== undefined && text !== formatSopValue(v.value)) {
        changes[v.name] = parseEditedSopValue(v.value, text);
      }
    }
  }
  const hasChanges = Object.keys(changes).length > 0;

  const startEditing = () =>
    setDrafts(Object.fromEntries(editableValues.map((v) => [v.name, formatSopValue(v.value)])));

  return (
    <div className="wc-sop-card" role="group" aria-label={t("sop.cardAria", { name: card.procedureName })}>
      <p className="wc-sop-card-title">{card.procedureName}</p>
      <p className="wc-sop-card-summary">{card.summary ?? t("sop.noSummary")}</p>
      {card.values.length > 0 && (
        <table className="wc-sop-values">
          <tbody>
            {card.values.map((v, i) => (
              <tr key={`${i}:${v.name}`}>
                <th scope="row">{v.label}</th>
                <td>
                  {editing && v.editable ? (
                    <input
                      type="text"
                      className="wc-sop-input"
                      aria-label={v.label}
                      value={drafts[v.name] ?? ""}
                      disabled={sent}
                      onChange={(e) => setDrafts({ ...drafts, [v.name]: e.target.value })}
                    />
                  ) : (
                    <span className="wc-sop-value">{formatSopValue(v.value)}</span>
                  )}
                  {v.aiGenerated && <span className="wc-sop-badge">{t("sop.aiGenerated")}</span>}
                  {v.needsCheck && (
                    <span className="wc-sop-badge" data-kind="check">
                      {t("sop.needsCheck")}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="wc-sop-actions">
        {editing ? (
          <>
            <button
              type="button"
              className="wc-sop-primary"
              disabled={sent || !hasChanges}
              onClick={() => onRespond("modify", changes)}
            >
              {t("sop.sendChanges")}
            </button>
            <button type="button" className="wc-sop-secondary" disabled={sent} onClick={() => setDrafts(null)}>
              {t("sop.back")}
            </button>
          </>
        ) : (
          <>
            {allows("confirm") && (
              <button type="button" className="wc-sop-primary" disabled={sent} onClick={() => onRespond("confirm")}>
                {t("sop.confirm")}
              </button>
            )}
            {allows("cancel") && (
              <button type="button" className="wc-sop-secondary" disabled={sent} onClick={() => onRespond("cancel")}>
                {t("sop.cancel")}
              </button>
            )}
            {allows("modify") && editableValues.length > 0 && (
              <button type="button" className="wc-sop-secondary" disabled={sent} onClick={startEditing}>
                {t("sop.modify")}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
