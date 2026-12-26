"use client";

import Link from "next/link";
import { hasMinRole } from "@/components/auth/role-gate";
import { valueSourceLabel } from "@/components/editor/run-results/sop-trace/sop-trace-labels";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  SopApprovalRequest,
  SopApprovalRequestAction,
  SopApprovalRequestCheck,
  SopApprovalRequestDecideInput,
  SopApprovalRequestParam,
  SopApprovalRequestStatus,
} from "@/lib/api/sop-approval-requests";
import { formatSopValue } from "@/lib/conversation/sop-prompts";
import { useT } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { selectCurrentRole, useWorkspaceStore } from "@/lib/stores/workspace-store";
import { formatDate } from "@/lib/utils/date";
import { buildExecutionHref } from "@/lib/workspace/href";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { isApprovalInProgress, remainingTimeText, splitChecks } from "./approval-request-model";
import { Notice } from "./notice";

export type ApprovalDecision = SopApprovalRequestDecideInput["decision"];

const STATUS_BADGE = {
  pending: "warning",
  approved: "success",
  rejected: "outline",
  expired: "outline",
  closed: "outline",
} as const satisfies Record<SopApprovalRequestStatus, string>;

interface ApprovalRequestCardProps {
  request: SopApprovalRequest;
  /** 남은 시간을 셀 지금 시각(ms) */
  now: number;
  onDecide: (request: SopApprovalRequest, decision: ApprovalDecision) => void;
}

/** 승인 요청 하나(CLE-SOP-APPROVAL 「화면」). 결정할 수 없는 구성원에게는 버튼을 보이지 않는다. */
export function ApprovalRequestCard({ request, now, onDecide }: ApprovalRequestCardProps) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const slug = useWorkspaceSlug();
  const role = useWorkspaceStore(selectCurrentRole);
  const { action, status } = request;
  const pending = status === "pending";
  const canDecide = hasMinRole(role, request.approverRole);

  return (
    <li
      className="space-y-3 rounded-md border border-[hsl(var(--border))] p-4"
      data-testid={`approval-request-${request.id}`}
    >
      <CheckNotices action={action} />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs text-[hsl(var(--muted-foreground))]">{action.procedureLabel}</p>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium">{action.toolLabel}</h3>
            <Badge variant="outline">
              {t(`procedureBooks.approvalRequests.effect.${action.effect}`)}
            </Badge>
            {request.dryRun && (
              <Badge variant="outline" title={t("procedureBooks.approvalRequests.testHint")}>
                {t("procedureBooks.approvalRequests.test")}
              </Badge>
            )}
          </div>
          {action.api && (
            <p className="break-all font-mono text-xs text-[hsl(var(--muted-foreground))]">
              {action.api}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge variant={STATUS_BADGE[status]}>
            {t(`procedureBooks.approvalRequests.status.${status}`)}
          </Badge>
          {isApprovalInProgress(request) && (
            <Badge variant="warning">{t("procedureBooks.approvalRequests.inProgress")}</Badge>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[hsl(var(--muted-foreground))]">
        <span>
          {t("procedureBooks.approvalRequests.requestedAt", {
            date: formatDate(request.createdAt, "datetime", locale),
          })}
        </span>
        {pending && (
          <span title={formatDate(request.expiresAt, "datetime", locale)}>
            {remainingTimeText(t, request.expiresAt, now)}
          </span>
        )}
        <Link
          href={buildExecutionHref(slug, request.workflowId, request.executionId)}
          className="font-medium text-[hsl(var(--foreground))] underline"
        >
          {t("procedureBooks.approvalRequests.openRun")}
        </Link>
      </div>
      <ActionValues params={action.params} />
      <Outcome request={request} />
      {pending && canDecide && (
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={() => onDecide(request, "reject")}>
            {t("procedureBooks.approvalRequests.reject")}
          </Button>
          <Button size="sm" onClick={() => onDecide(request, "approve")}>
            {t("procedureBooks.approvalRequests.approve")}
          </Button>
        </div>
      )}
      {pending && !canDecide && request.approverRole === "admin" && (
        <p className="text-right text-xs text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.approvalRequests.adminOnly")}
        </p>
      )}
    </li>
  );
}

/** 확정하기 전에 한 검증의 결과. 맞지 않아도 담당자가 판단할 수 있게 결정은 막지 않는다. */
function CheckNotices({ action }: { action: SopApprovalRequestAction }) {
  const t = useT();
  const { failed, undecidable, passed } = splitChecks(action.checks);
  return (
    <>
      {failed.length > 0 && (
        <Notice tone="warning">
          <p className="font-medium">{t("procedureBooks.approvalRequests.checks.failed")}</p>
          <CheckLines checks={failed} params={action.params} />
        </Notice>
      )}
      {undecidable.length > 0 && (
        <Notice tone="info">
          <CheckLines checks={undecidable} params={action.params} />
        </Notice>
      )}
      {passed && (
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.approvalRequests.checks.passed")}
        </p>
      )}
    </>
  );
}

function CheckLines({
  checks,
  params,
}: {
  checks: SopApprovalRequestCheck[];
  params: SopApprovalRequestParam[];
}) {
  const t = useT();
  return (
    <ul className="space-y-1">
      {checks.map(({ kind, target, verdict, reason }) => {
        const outcome = verdict === "false" ? "Failed" : "Undecidable";
        const label = params.find(({ name }) => name === target)?.label ?? target;
        return (
          <li key={`${kind}:${target}`}>
            <p>{t(`procedureBooks.approvalRequests.checks.${kind}${outcome}`, { target: label })}</p>
            {reason && (
              <p className="text-xs">{t("procedureBooks.approvalRequests.checks.reason", { reason })}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ActionValues({ params }: { params: SopApprovalRequestParam[] }) {
  const t = useT();
  if (params.length === 0) {
    return (
      <p className="text-sm text-[hsl(var(--muted-foreground))]">
        {t("procedureBooks.approvalRequests.values.empty")}
      </p>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">{t("procedureBooks.approvalRequests.values.caption")}</caption>
        <thead>
          <tr className="border-b border-[hsl(var(--border))] text-left text-xs text-[hsl(var(--muted-foreground))]">
            <th scope="col" className="py-1.5 pr-3 font-medium">
              {t("procedureBooks.approvalRequests.values.name")}
            </th>
            <th scope="col" className="py-1.5 pr-3 font-medium">
              {t("procedureBooks.approvalRequests.values.value")}
            </th>
            <th scope="col" className="py-1.5 font-medium">
              {t("procedureBooks.approvalRequests.values.source")}
            </th>
          </tr>
        </thead>
        <tbody>
          {params.map(({ name, label, value, source, internal }) => (
            <tr key={name} className="border-b border-[hsl(var(--border))] last:border-0">
              <th scope="row" className="py-1.5 pr-3 text-left align-top font-normal">
                {label}
                {internal && (
                  <Badge variant="outline" className="ml-2">
                    {t("procedureBooks.approvalRequests.values.internal")}
                  </Badge>
                )}
              </th>
              <td className="whitespace-pre-wrap break-words py-1.5 pr-3 align-top">
                {formatSopValue(value) || "—"}
              </td>
              <td className="whitespace-nowrap py-1.5 align-top text-[hsl(var(--muted-foreground))]">
                {valueSourceLabel(t, source)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 결정한 사람 · 시각 · 글, 종료한 까닭, 처리 결과 */
function Outcome({ request }: { request: SopApprovalRequest }) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const { status, decidedAt, decidedBy, memo, customerMessage, closeReason, result } = request;
  if (status === "pending") return null;
  return (
    <div className="space-y-2 rounded-md bg-[hsl(var(--muted)/0.5)] p-3 text-sm empty:hidden">
      {(status === "approved" || status === "rejected") && decidedAt && (
        <p>
          {t(`procedureBooks.approvalRequests.decided.${status}`, {
            name: decidedBy?.name ?? t("procedureBooks.approvalRequests.decided.unknownUser"),
            date: formatDate(decidedAt, "datetime", locale),
          })}
        </p>
      )}
      {closeReason && <p>{t(`procedureBooks.approvalRequests.closeReason.${closeReason}`)}</p>}
      {memo && <Written label={t("procedureBooks.approvalRequests.memo")} text={memo} />}
      {customerMessage && (
        <Written
          label={t("procedureBooks.approvalRequests.customerMessage")}
          text={customerMessage}
        />
      )}
      {result && (
        <div>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            {t("procedureBooks.approvalRequests.resultLabel")}
          </p>
          <p>{t(`procedureBooks.approvalRequests.result.${result}`)}</p>
          {result === "unknown" && (
            <p className="font-medium">{t("procedureBooks.approvalRequests.unknownFollowUp")}</p>
          )}
        </div>
      )}
    </div>
  );
}

function Written({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <p className="text-xs text-[hsl(var(--muted-foreground))]">{label}</p>
      <p className="whitespace-pre-wrap break-words">{text}</p>
    </div>
  );
}
