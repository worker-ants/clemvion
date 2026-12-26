"use client";

import { useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  SOP_APPROVAL_REQUEST_TEXT_MAX,
  type SopApprovalRequest,
  type SopApprovalRequestDecideInput,
} from "@/lib/api/sop-approval-requests";
import { useT } from "@/lib/i18n";
import type { ApprovalDecision } from "./approval-request-card";
import { Notice } from "./notice";

export interface ApprovalDecisionTarget {
  request: SopApprovalRequest;
  decision: ApprovalDecision;
}

interface ApprovalRequestDialogProps {
  /** 결정할 요청. 없으면 닫혀 있다. */
  target: ApprovalDecisionTarget | null;
  pending: boolean;
  /** 다시 보낼 수 있는 실패의 문구 */
  error: string | null;
  onClose: () => void;
  onSubmit: (input: SopApprovalRequestDecideInput) => void;
}

/** 승인 · 거절 대화상자(CLE-SOP-APPROVAL 「화면」). 보내는 동안에는 닫지 않는다. */
export function ApprovalRequestDialog({ target, ...form }: ApprovalRequestDialogProps) {
  return (
    <Dialog open={target !== null} onOpenChange={(next) => !next && !form.pending && form.onClose()}>
      <DialogContent className="max-w-lg">
        {target && <DecisionForm target={target} {...form} />}
      </DialogContent>
    </Dialog>
  );
}

function DecisionForm({
  target: { request, decision },
  pending,
  error,
  onClose,
  onSubmit,
}: ApprovalRequestDialogProps & { target: ApprovalDecisionTarget }) {
  const t = useT();
  const [memo, setMemo] = useState("");
  const [customerMessage, setCustomerMessage] = useState("");
  const approving = decision === "approve";

  const submit = () => {
    const trimmedMemo = memo.trim();
    const trimmedMessage = customerMessage.trim();
    onSubmit({
      decision,
      ...(trimmedMemo && { memo: trimmedMemo }),
      ...(trimmedMessage && { customerMessage: trimmedMessage }),
    });
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {approving
            ? t("procedureBooks.approvalRequests.approveTitle")
            : t("procedureBooks.approvalRequests.rejectTitle")}
        </DialogTitle>
        <DialogDescription>
          {request.action.procedureLabel} · {request.action.toolLabel}
        </DialogDescription>
      </DialogHeader>
      {approving ? (
        <Notice tone={request.dryRun ? "info" : "warning"}>
          {request.dryRun
            ? t("procedureBooks.approvalRequests.approveTest")
            : t("procedureBooks.approvalRequests.approveExternal")}
        </Notice>
      ) : (
        <p className="text-sm">{t("procedureBooks.approvalRequests.rejectDescription")}</p>
      )}
      <TextField
        label={t("procedureBooks.approvalRequests.memo")}
        hint={t("procedureBooks.approvalRequests.memoHint")}
        value={memo}
        disabled={pending}
        onChange={setMemo}
      />
      {!approving && (
        <TextField
          label={t("procedureBooks.approvalRequests.customerMessageInput")}
          hint={t("procedureBooks.approvalRequests.customerMessageHint")}
          value={customerMessage}
          disabled={pending}
          onChange={setCustomerMessage}
        />
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" variant={approving ? "default" : "destructive"} disabled={pending}>
          {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {approving
            ? t("procedureBooks.approvalRequests.approve")
            : t("procedureBooks.approvalRequests.reject")}
        </Button>
      </DialogFooter>
    </form>
  );
}

function TextField({
  label,
  hint,
  value,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const t = useT();
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <p id={`${id}-hint`} className="text-xs text-[hsl(var(--muted-foreground))]">
        {hint}
      </p>
      <textarea
        id={id}
        aria-describedby={`${id}-hint`}
        value={value}
        maxLength={SOP_APPROVAL_REQUEST_TEXT_MAX}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        rows={3}
        className="w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] disabled:opacity-50"
      />
      <p className="text-right text-xs text-[hsl(var(--muted-foreground))]">
        {t("procedureBooks.approve.noteCount", {
          count: value.length,
          max: SOP_APPROVAL_REQUEST_TEXT_MAX,
        })}
      </p>
    </div>
  );
}
