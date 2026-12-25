"use client";

import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { useT } from "@/lib/i18n";
import { issuesAt, plainRecord, putKey, type Binding } from "./binding-model";
import { BindingSection, IssueNotes } from "./binding-fields";
import { JsonField } from "./form-fields";

/** 웹훅 칸. 본문과 응답 예시다. 주소 · 메서드 · 헤더 · 서명 키는 웹훅 통합에서 정하므로 칸이 없다. */
export function WebhookRequest({
  binding,
  issues,
  onChange,
}: {
  binding: Binding;
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (binding: Binding) => void;
}) {
  const t = useT();
  const params = plainRecord(binding.params);

  return (
    <BindingSection title={t("procedureBooks.binding.webhookRequest")} path="binding.params" issues={issues}>
      <JsonField
        label={t("procedureBooks.binding.webhookBody")}
        path="binding.params.body"
        value={params.body}
        rows={6}
        hint={t("procedureBooks.binding.webhookBodyHint")}
        onChange={(value) => onChange(putKey(binding, "params", value === undefined ? undefined : { ...params, body: value }))}
        notes={<IssueNotes issues={issuesAt(issues, "binding.params.body")} />}
      />
      <JsonField
        label={t("procedureBooks.binding.responseExample")}
        path="binding.responseExample"
        value={binding.responseExample}
        rows={6}
        hint={t("procedureBooks.binding.webhookResponseExampleHint")}
        onChange={(value) => onChange(putKey(binding, "responseExample", value))}
        notes={<IssueNotes issues={issuesAt(issues, "binding.responseExample")} />}
      />
    </BindingSection>
  );
}
