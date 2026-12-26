"use client";

import { useId, useMemo, useState } from "react";
import { Info } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/lib/i18n";
import {
  buildSopCardFormData,
  collectSopChanges,
  formatSopValue,
  isSopValueMasked,
  readSopPendingPrompts,
  sopCardKey,
  sopValueEditKind,
  type SopCardDecision,
  type SopCardDrafts,
  type SopPendingChoice,
  type SopPendingConfirmation,
  type SopPendingConfirmationValue,
} from "@/lib/conversation/sop-prompts";

/**
 * SOP 에이전트 노드가 기다릴 때 대화 미리보기의 마지막 응답 아래에 보이는 확인 카드와 선택지.
 * 표시와 응답 규칙은 CLE-NODE-SOP-CARD 「표면별 표시와 응답」 · 「선택지」가 정한다.
 *
 * - 카드: 값 표와 AI 작성 · 확인 필요 표시, 확정 · 취소 · 수정 버튼. 수정은 `editable` 값을 그 자리에서 고친다.
 *   세 버튼 모두 `onRespond` 로 `execution.submit_form` 의 `formData` 를 넘긴다. 카드의 `allowedDecisions` 에 없는
 *   응답은 버튼을 그리지 않는다. 승인을 기다리는 카드에는 취소만 남는다.
 * - 선택지: 버튼마다 그 문구를 `onChoose` 로 넘기고 호출자가 보통 메시지(`execution.submit_message`)로 보낸다.
 *
 * 응답한 카드는 호출자가 store 의 `pendingConfirmations` 를 비워 내린다(`resumeFromSopConfirmation`).
 */
export interface SopPendingPromptsProps {
  /** store 의 `waitingConversationConfig`. 카드 · 선택지가 없으면 아무것도 그리지 않는다 */
  conversationConfig: unknown;
  /** AI 응답을 기다리는 동안 버튼을 잠근다 */
  isDisabled: boolean;
  /**
   * 카드 응답. `decisionText` 는 누른 버튼의 이름이고 호출자가 보낸 직후의 사용자 메시지로 쓴다.
   * 서버도 고른 버튼의 문구를 대화 기록에 남기고 다음 대화 스냅샷이 이 메시지를 덮는다.
   * 보냈으면 `true` 다. `false` 면 수정 칸과 고치던 글을 그대로 둔다. 없으면 카드 버튼을 잠근다.
   *
   * `drafts` 는 보낼 때 수정 칸을 열어 둔 카드 모두의 글이다. 응답 하나에 카드가 모두 내려가므로 실패해 다시
   * 띄울 때 이 글을 `initialDrafts` 로 받아 채운다(CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과 폼이 실패했을 때」).
   */
  onRespond?: (
    formData: Record<string, unknown>,
    decisionText: string,
    drafts: SopCardDrafts,
  ) => boolean;
  /** 선택지 응답. 보내지 못했으면 `false` 다 */
  onChoose: (label: string) => boolean;
  /**
   * 처음 그릴 때 채울 수정 칸의 글. 글이 있는 카드는 수정 칸을 연 채로 그린다.
   * 마운트 때만 읽으므로 값을 바꿔 다시 채우려면 호출자가 `key` 를 바꿔 새로 그려야 한다.
   */
  initialDrafts?: SopCardDrafts;
}

export function SopPendingPrompts({
  conversationConfig,
  isDisabled,
  onRespond,
  onChoose,
  initialDrafts,
}: SopPendingPromptsProps) {
  const [drafts, setDrafts] = useState<SopCardDrafts>(initialDrafts ?? {});
  const prompts = useMemo(
    () => readSopPendingPrompts(conversationConfig),
    [conversationConfig],
  );
  if (prompts.confirmations.length === 0 && prompts.choices.length === 0) {
    return null;
  }
  return (
    <div className="mt-3 flex flex-col gap-3" data-testid="sop-pending-prompts">
      {prompts.confirmations.map((card) => {
        // 같은 요청 건이 새 카드를 내면 키가 달라져 수정 중이던 글을 버린다.
        const key = sopCardKey(card);
        return (
          <SopConfirmationCard
            key={key}
            card={card}
            isDisabled={isDisabled || !onRespond}
            drafts={drafts[key] ?? null}
            onDraftsChange={(next) =>
              setDrafts((prev) => {
                const others = { ...prev };
                delete others[key];
                return next ? { ...others, [key]: next } : others;
              })
            }
            onRespond={(formData, decisionText) =>
              onRespond?.(formData, decisionText, drafts) ?? false
            }
          />
        );
      })}
      {prompts.choices.map((choice) => (
        <SopChoiceButtons
          key={choice.caseId}
          choice={choice}
          isDisabled={isDisabled}
          onChoose={onChoose}
        />
      ))}
    </div>
  );
}

function SopConfirmationCard({
  card,
  isDisabled,
  drafts: savedDrafts,
  onDraftsChange,
  onRespond,
}: {
  card: SopPendingConfirmation;
  isDisabled: boolean;
  /** 수정 중이면 고칠 수 있는 값마다 입력 칸 글을 둔다. `null` 이면 수정 중이 아니다 */
  drafts: Record<string, string> | null;
  onDraftsChange: (next: Record<string, string> | null) => void;
  onRespond: (formData: Record<string, unknown>, decisionText: string) => boolean;
}) {
  const t = useT();
  const editableValues = card.values.filter((v) => v.editable);
  // 수정을 받지 않는 카드는 고치던 글이 남아 있어도 수정 칸을 열지 않는다.
  const drafts = card.allowedDecisions.includes("modify") ? savedDrafts : null;
  const editing = drafts !== null;
  const { changes, invalid, masked } = useMemo(
    () =>
      drafts
        ? collectSopChanges(card.values, drafts)
        : { changes: {}, invalid: [], masked: [] },
    [card.values, drafts],
  );
  const canSubmitModify =
    editing &&
    invalid.length === 0 &&
    masked.length === 0 &&
    Object.keys(changes).length > 0;

  const decisionLabel = (decision: SopCardDecision): string => {
    switch (decision) {
      case "confirm":
        return t("editor.sopCard.confirm");
      case "cancel":
        return t("editor.sopCard.cancel");
      case "modify":
        return t("editor.sopCard.modify");
    }
  };

  const respond = (decision: SopCardDecision, edited?: Record<string, unknown>) => {
    const sent = onRespond(
      buildSopCardFormData(card, decision, edited),
      decisionLabel(decision),
    );
    // 보내지 못했으면 고치던 글을 남겨 다시 보낼 수 있게 한다.
    if (sent) onDraftsChange(null);
  };

  // 입력 칸의 처음 글은 보이던 값이다. 참거짓은 선택 상자 값(`"true"` · `"false"`)과 같은 글이 된다.
  // 가려진 값은 마스킹 마커가 다시 입력이 되지 않게 빈 칸으로 시작한다(CLE-API-EGRESS 규칙 9).
  const startEditing = () => {
    onDraftsChange(
      Object.fromEntries(
        editableValues.map((v) => [
          v.name,
          isSopValueMasked(v.value) ? "" : formatSopValue(v.value),
        ]),
      ),
    );
  };

  return (
    <section
      aria-label={t("editor.sopCard.ariaLabel")}
      data-testid="sop-confirmation-card"
      className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 text-sm"
    >
      <header className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{card.procedureName}</span>
        <Badge variant="outline">{t(`editor.sopCard.actionKind.${card.actionKind}`)}</Badge>
        <Badge variant={card.level === "approve" ? "warning" : "outline"}>
          {t(`editor.sopCard.level.${card.level}`)}
        </Badge>
      </header>
      {card.raisedBy && (
        <p className="mt-1 flex items-start gap-1 text-xs text-[hsl(var(--muted-foreground))]">
          <Info className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{card.raisedBy}</span>
        </p>
      )}
      <p
        className={
          card.summary
            ? "mt-2 whitespace-pre-wrap break-words"
            : "mt-2 text-[hsl(var(--muted-foreground))]"
        }
      >
        {card.summary ?? t("editor.sopCard.noSummary")}
      </p>

      {card.values.length > 0 && (
        <table className="mt-2 w-full text-xs">
          <tbody>
            {card.values.map((v) => (
              <SopCardValueRow
                key={v.name}
                value={v}
                draft={drafts && v.editable ? (drafts[v.name] ?? "") : null}
                invalid={invalid.includes(v.name)}
                maskedInput={masked.includes(v.name)}
                onDraftChange={(next) => onDraftsChange({ ...drafts, [v.name]: next })}
              />
            ))}
          </tbody>
        </table>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {editing ? (
          <SopCardEditButtons
            canSubmit={!isDisabled && canSubmitModify}
            onSubmit={() => respond("modify", changes)}
            onBack={() => onDraftsChange(null)}
          />
        ) : (
          <SopCardDecisionButtons
            allowed={card.allowedDecisions}
            isDisabled={isDisabled}
            hasEditableValues={editableValues.length > 0}
            onConfirm={() => respond("confirm")}
            onCancel={() => respond("cancel")}
            onModify={startEditing}
          />
        )}
      </div>
    </section>
  );
}

/** 카드의 값 한 줄. 이름과 값(또는 수정 칸), AI 작성 · 확인 필요 표시를 그린다. */
function SopCardValueRow({
  value,
  draft,
  invalid,
  maskedInput,
  onDraftChange,
}: {
  value: SopPendingConfirmationValue;
  /** 수정 칸의 글. `null` 이면 수정 중이 아니거나 고칠 수 없는 값이라 보이던 값을 그린다 */
  draft: string | null;
  invalid: boolean;
  maskedInput: boolean;
  onDraftChange: (next: string) => void;
}) {
  const t = useT();
  return (
    <tr className="border-t border-[hsl(var(--border))]">
      <th
        scope="row"
        className="w-1/3 py-1.5 pr-2 text-left align-top font-medium text-[hsl(var(--muted-foreground))]"
      >
        {value.label}
      </th>
      <td className="py-1.5 align-top">
        {draft !== null ? (
          <SopValueEditor
            value={value}
            draft={draft}
            invalid={invalid}
            maskedInput={maskedInput}
            onChange={onDraftChange}
          />
        ) : (
          <span className="whitespace-pre-wrap break-words">
            {formatSopValue(value.value) || "—"}
          </span>
        )}
        {(value.aiGenerated || value.needsCheck) && (
          <span className="mt-1 flex flex-wrap gap-1">
            {value.aiGenerated && (
              <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                {t("editor.sopCard.aiGenerated")}
              </Badge>
            )}
            {value.needsCheck && (
              <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                {t("editor.sopCard.needsCheck")}
              </Badge>
            )}
          </span>
        )}
      </td>
    </tr>
  );
}

/** 수정 중이 아닐 때의 확정 · 취소 · 수정 버튼. 카드가 받는 응답만 그리고, 고칠 수 있는 값이 없으면 수정만 잠근다. */
function SopCardDecisionButtons({
  allowed,
  isDisabled,
  hasEditableValues,
  onConfirm,
  onCancel,
  onModify,
}: {
  allowed: readonly SopCardDecision[];
  isDisabled: boolean;
  hasEditableValues: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onModify: () => void;
}) {
  const t = useT();
  return (
    <>
      {allowed.includes("confirm") && (
        <Button type="button" size="sm" disabled={isDisabled} onClick={onConfirm}>
          {t("editor.sopCard.confirm")}
        </Button>
      )}
      {allowed.includes("cancel") && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isDisabled}
          onClick={onCancel}
        >
          {t("editor.sopCard.cancel")}
        </Button>
      )}
      {allowed.includes("modify") && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isDisabled || !hasEditableValues}
          title={hasEditableValues ? undefined : t("editor.sopCard.noEditableValues")}
          onClick={onModify}
        >
          {t("editor.sopCard.modify")}
        </Button>
      )}
    </>
  );
}

/** 수정 중일 때의 변경 내용 보내기 · 돌아가기 버튼. 돌아가기는 늘 누를 수 있다. */
function SopCardEditButtons({
  canSubmit,
  onSubmit,
  onBack,
}: {
  canSubmit: boolean;
  onSubmit: () => void;
  onBack: () => void;
}) {
  const t = useT();
  return (
    <>
      <Button type="button" size="sm" disabled={!canSubmit} onClick={onSubmit}>
        {t("editor.sopCard.submitModify")}
      </Button>
      <Button type="button" size="sm" variant="outline" onClick={onBack}>
        {t("editor.sopCard.cancelModify")}
      </Button>
    </>
  );
}

function SopValueEditor({
  value,
  draft,
  invalid,
  maskedInput,
  onChange,
}: {
  value: SopPendingConfirmationValue;
  draft: string;
  /** 형식이 틀린 글이다. */
  invalid: boolean;
  /** 마스킹 마커가 든 글이다. 보낼 수 없다. */
  maskedInput: boolean;
  onChange: (next: string) => void;
}) {
  const t = useT();
  const kind = sopValueEditKind(value.value);
  // 카드가 여럿이면 값 이름이 겹칠 수 있어 이름으로 id 를 만들지 않는다.
  const errorId = useId();
  const hasError = invalid || maskedInput;
  const common = {
    "aria-label": value.label,
    "aria-invalid": hasError || undefined,
    "aria-describedby": hasError ? errorId : undefined,
  };
  return (
    <div className="flex flex-col gap-1">
      {kind === "boolean" ? (
        <select
          {...common}
          className="h-8 rounded-md border border-[hsl(var(--input))] bg-transparent px-2 text-xs"
          value={draft === "true" ? "true" : "false"}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="true">{t("editor.sopCard.booleanTrue")}</option>
          <option value="false">{t("editor.sopCard.booleanFalse")}</option>
        </select>
      ) : kind === "json" ? (
        <textarea
          {...common}
          className="min-h-16 w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-2 py-1 font-mono text-xs"
          value={draft}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        // 수 칸도 글로 받는다. `type="number"` 는 브라우저가 쉼표를 막아 「1,000」 을 쓸 수 없다.
        // `inputMode="decimal"` 도 주지 않는다. iPhone 의 소수 자판에는 부호 키가 없어 음수를 쓸 수 없다.
        <Input
          {...common}
          className="h-8 text-xs"
          type="text"
          value={draft}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {isSopValueMasked(value.value) && (
        <span className="text-[11px] text-[hsl(var(--muted-foreground))]">
          {t("editor.sopCard.maskedHint")}
        </span>
      )}
      {hasError && (
        <span id={errorId} className="text-[11px] text-[hsl(var(--destructive))]">
          {maskedInput
            ? t("editor.sopCard.maskedValue")
            : kind === "number"
              ? t("editor.sopCard.invalidNumber")
              : t("editor.sopCard.invalidJson")}
        </span>
      )}
    </div>
  );
}

function SopChoiceButtons({
  choice,
  isDisabled,
  onChoose,
}: {
  choice: SopPendingChoice;
  isDisabled: boolean;
  onChoose: (label: string) => boolean;
}) {
  const t = useT();
  return (
    <div
      role="group"
      aria-label={t("editor.sopCard.choicesLabel")}
      data-testid="sop-choice"
      className="flex flex-col gap-2"
    >
      <p className="text-xs text-[hsl(var(--muted-foreground))]">
        {t("editor.sopCard.choicesLabel")}
      </p>
      <div className="flex flex-wrap gap-2">
        {choice.options.map((option) => (
          <Button
            key={option.procedureId}
            type="button"
            size="sm"
            variant="outline"
            disabled={isDisabled}
            onClick={() => onChoose(option.label)}
          >
            {option.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
