"use client";

import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { useT } from "@/lib/i18n";
import { MAX_EMAIL_RECIPIENTS, emailRecipients, issuesAt, plainRecord, putKey, setRecipient, type Binding } from "./binding-model";
import { BindingSection, IssueNotes, ValueExpressionInput } from "./binding-fields";
import { FieldRow } from "./form-fields";

/** 이메일 칸. 받는 주소 · 제목 · 본문이다. 보내는 주소는 이메일 통합의 기본 주소라 칸이 없다. */
export function EmailRequest({
  binding,
  inputFields,
  issues,
  onChange,
}: {
  binding: Binding;
  inputFields: readonly string[];
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (binding: Binding) => void;
}) {
  const t = useT();
  const params = plainRecord(binding.params);
  const recipients = emailRecipients(params.to);
  const setPart = (part: "to" | "subject" | "text", value: unknown) => onChange(putKey(binding, "params", putKey(params, part, value)));
  const setRecipients = (next: readonly unknown[]) => setPart("to", next.length > 0 ? next : undefined);

  return (
    <BindingSection title={t("procedureBooks.binding.emailRequest")} path="binding.params" issues={issues}>
      <BindingSection
        title={t("procedureBooks.binding.emailTo")}
        path="binding.params.to"
        hint={t("procedureBooks.binding.emailToHint")}
        issues={issues}
      >
        {recipients.map((recipient, index) => {
          const path = `binding.params.to[${index}]`;
          const label = t("procedureBooks.binding.emailRecipient", { index: index + 1 });
          return (
            <FieldRow key={path} label={label} path={path} notes={<IssueNotes issues={issuesAt(issues, path)} />}>
              {(id, describedBy) => (
                <div className="flex flex-wrap items-center gap-1.5">
                  <ValueExpressionInput
                    id={id}
                    describedBy={describedBy}
                    field={label}
                    value={recipient}
                    inputFields={inputFields}
                    allowPrincipal={false}
                    onChange={(value) => setRecipients(setRecipient(recipients, index, value))}
                  />
                  {recipient !== undefined && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={t("procedureBooks.binding.emailRemoveRecipient", { index: index + 1 })}
                      onClick={() => setRecipients(setRecipient(recipients, index, undefined))}
                    >
                      <X className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                  )}
                </div>
              )}
            </FieldRow>
          );
        })}
        <div className="px-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={recipients.length >= MAX_EMAIL_RECIPIENTS}
            onClick={() => setRecipients([...recipients.filter((item) => item !== undefined), ""])}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            {t("procedureBooks.binding.emailAddRecipient")}
          </Button>
        </div>
      </BindingSection>
      <FieldRow
        label={t("procedureBooks.binding.emailSubject")}
        path="binding.params.subject"
        notes={<IssueNotes issues={issuesAt(issues, "binding.params.subject")} />}
      >
        {(id, describedBy) => (
          <ValueExpressionInput
            id={id}
            describedBy={describedBy}
            field={t("procedureBooks.binding.emailSubject")}
            value={params.subject}
            inputFields={inputFields}
            allowPrincipal
            onChange={(value) => setPart("subject", value)}
          />
        )}
      </FieldRow>
      <FieldRow
        label={t("procedureBooks.binding.emailText")}
        path="binding.params.text"
        hint={t("procedureBooks.binding.emailTextHint")}
        notes={<IssueNotes issues={issuesAt(issues, "binding.params.text")} />}
      >
        {(id, describedBy) => (
          <ValueExpressionInput
            id={id}
            describedBy={describedBy}
            field={t("procedureBooks.binding.emailText")}
            value={params.text}
            inputFields={inputFields}
            allowPrincipal
            multiline
            onChange={(value) => setPart("text", value)}
          />
        )}
      </FieldRow>
    </BindingSection>
  );
}
