"use client";

import { useState, type FormEvent } from "react";
import { useTranslation } from "@/lib/i18n";

interface FieldDef {
  name?: string;
  key?: string;
  label?: string;
  type?: string;
  required?: boolean;
  options?: Array<{ value: unknown; label?: string } | string>;
}

/** `<input type>` 이 그대로 있는 필드 종류. 나머지는 한 줄 글로 받는다. */
const INPUT_TYPES = new Set(["number", "email", "date"]);

interface DynamicFormProps {
  config: Record<string, unknown> | undefined;
  /**
   * 검증 실패 문구(`400 VALIDATION_ERROR` 의 `details[]`, 키는 `field`). 그 필드 칸 아래에 그리고 입력값은
   * 그대로 둔다(REQ-WCWIDGET-041). 폼에 없는 필드의 문구는 폼 위에 모아 그린다.
   */
  fieldErrors?: Record<string, string>;
  /** 제출한 뒤 응답을 기다리는 동안 입력칸과 제출 버튼을 끈다. 입력한 값은 남는다. */
  disabled?: boolean;
  onSubmit: (data: Record<string, unknown>) => void;
}

function fieldsOf(config: Record<string, unknown> | undefined): FieldDef[] {
  const raw = (config?.fields ?? config?.schema) as unknown;
  return Array.isArray(raw) ? (raw as FieldDef[]) : [];
}
function nameOf(f: FieldDef, i: number): string {
  return f.name ?? f.key ?? `field_${i}`;
}
function optionValue(o: { value: unknown; label?: string } | string): string {
  return typeof o === "string" ? o : String(o.value ?? "");
}
function textOf(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}
/** 체크는 누르지 않은 상태도 답이라 처음부터 `false` 로 둔다. */
function initialValues(fields: FieldDef[]): Record<string, unknown> {
  return Object.fromEntries(fields.flatMap((f, i) => (f.type === "checkbox" ? [[nameOf(f, i), false]] : [])));
}

// Form 노드의 폼과 AI 가 띄운 폼을 그리고 submit_form 으로 보낸다. CLE-WEBCHAT-WIDGET 「패널」,
// CLE-WEBCHAT-WIDGET-SCREEN 「AI 폼」, CLE-EIA-INBOUND.
// radio 는 좁은 패널에서 자리를 덜 차지하는 선택 목록으로 그린다.
export function DynamicForm({ config, fieldErrors, disabled, onSubmit }: DynamicFormProps) {
  const t = useTranslation();
  const fields = fieldsOf(config);
  const [values, setValues] = useState<Record<string, unknown>>(() => initialValues(fields));

  if (fields.length === 0) return null;

  const names = new Set(fields.map(nameOf));
  // 폼에 없는 필드의 문구 — 버리면 사용자가 무엇을 고쳐야 하는지 알 수 없다.
  const orphanErrors = Object.entries(fieldErrors ?? {}).filter(([field]) => !names.has(field));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    onSubmit(values);
  };
  const set = (name: string, v: unknown) => setValues((prev) => ({ ...prev, [name]: v }));

  const title = textOf(config?.title);
  const description = textOf(config?.description);

  return (
    <form className="wc-form" onSubmit={submit}>
      {title && <p className="wc-form-title">{title}</p>}
      {description && <p className="wc-form-description">{description}</p>}
      {orphanErrors.map(([field, message]) => (
        <p key={field} className="wc-form-error" role="alert">
          {message}
        </p>
      ))}
      {fields.map((f, i) => {
        const name = nameOf(f, i);
        const id = `wc-field-${name}`;
        const error = fieldErrors?.[name];
        const errorId = `${id}-error`;
        const inputProps = {
          id,
          required: f.required,
          disabled,
          ...(error ? { "aria-invalid": true as const, "aria-describedby": errorId } : {}),
        };
        return (
          <div key={name} className="wc-form-row">
            <label htmlFor={id}>
              {f.label || name}
              {f.required ? " *" : ""}
            </label>
            {(f.type === "select" || f.type === "radio") && f.options ? (
              <select {...inputProps} onChange={(e) => set(name, e.target.value)}>
                <option value="">{t("form.selectPlaceholder")}</option>
                {f.options.map((o) => {
                  const v = optionValue(o);
                  return (
                    <option key={v} value={v}>
                      {typeof o === "string" ? o : (o.label || v)}
                    </option>
                  );
                })}
              </select>
            ) : f.type === "textarea" ? (
              <textarea {...inputProps} rows={3} onChange={(e) => set(name, e.target.value)} />
            ) : f.type === "checkbox" ? (
              <input {...inputProps} type="checkbox" onChange={(e) => set(name, e.target.checked)} />
            ) : (
              <input
                {...inputProps}
                type={f.type && INPUT_TYPES.has(f.type) ? f.type : "text"}
                onChange={(e) => set(name, e.target.value)}
              />
            )}
            {error && (
              <p id={errorId} className="wc-form-error" role="alert">
                {error}
              </p>
            )}
          </div>
        );
      })}
      <button type="submit" className="wc-form-submit" disabled={disabled}>
        {t("form.submit")}
      </button>
    </form>
  );
}
