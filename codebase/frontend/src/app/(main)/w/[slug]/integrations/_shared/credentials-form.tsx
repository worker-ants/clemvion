"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AuthVariant, CredentialField } from "@/lib/api/integrations";

interface Props {
  variant: AuthVariant;
  values: Record<string, unknown>;
  /** When editing/rotating, existing secret fields are hidden; user may type to replace */
  secretsMasked?: boolean;
  onChange: (key: string, value: unknown) => void;
}

export function CredentialsForm({
  variant,
  values,
  secretsMasked,
  onChange,
}: Props) {
  return (
    <div className="space-y-4">
      {variant.fields.map((f) => (
        <Field
          key={f.key}
          field={f}
          value={values[f.key]}
          secretsMasked={secretsMasked}
          onChange={(v) => onChange(f.key, v)}
        />
      ))}
    </div>
  );
}

interface FieldProps {
  field: CredentialField;
  value: unknown;
  secretsMasked?: boolean;
  onChange: (value: unknown) => void;
}

function Field({ field, value, secretsMasked, onChange }: FieldProps) {
  const id = `cred-${field.key}`;

  if (field.type === "enum" && field.enum) {
    return (
      <div>
        <Label htmlFor={id}>
          {field.label}
          {field.required && <span className="ml-0.5 text-red-500">*</span>}
        </Label>
        <select
          id={id}
          value={(value as string) ?? field.default ?? ""}
          onChange={(e) => onChange(e.target.value)}
          className="flex h-10 w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm"
        >
          {!field.required && <option value="">—</option>}
          {field.enum.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
        {field.description && (
          <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
            {field.description}
          </p>
        )}
      </div>
    );
  }

  if (field.type === "record") {
    return <RecordField id={id} field={field} value={value} onChange={onChange} />;
  }

  const inputType =
    field.type === "number"
      ? "number"
      : field.secret
        ? "password"
        : "text";

  const placeholder =
    secretsMasked && field.secret
      ? "Leave blank to keep existing"
      : field.placeholder;

  return (
    <div>
      <Label htmlFor={id}>
        {field.label}
        {field.required && <span className="ml-0.5 text-red-500">*</span>}
      </Label>
      <Input
        id={id}
        type={inputType}
        value={toDisplay(value)}
        placeholder={placeholder}
        onChange={(e) => {
          const v = e.target.value;
          if (field.type === "number") {
            onChange(v === "" ? undefined : Number(v));
          } else {
            onChange(v === "" ? undefined : v);
          }
        }}
      />
      {field.description && (
        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
          {field.description}
        </p>
      )}
    </div>
  );
}

/**
 * JSON 객체를 글자로 입력받는 칸. 입력 도중의 글자는 아직 JSON 이 아니라서 친 글자를 따로 들고 있다. 폼 값은 JSON 객체로
 * 읽히면 객체이고, 아니면 친 글자 그대로다(서버가 객체가 아니라고 거부한다).
 */
function RecordField({
  id,
  field,
  value,
  onChange,
}: {
  id: string;
  field: CredentialField;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const [draft, setDraft] = useState("");
  // 인증 방식을 바꾸면 폼이 값을 비운다. 친 글자가 지금 값과 다르면 값을 보여 준다.
  const text =
    toRecordText(parseRecord(draft)) === toRecordText(value)
      ? draft
      : toRecordText(value);
  return (
    <div>
      <Label htmlFor={id}>
        {field.label}
        {field.required && <span className="ml-0.5 text-red-500">*</span>}
      </Label>
      <textarea
        id={id}
        value={text}
        placeholder='{"X-Example": "value"}'
        onChange={(e) => {
          setDraft(e.target.value);
          onChange(parseRecord(e.target.value));
        }}
        rows={3}
        className="flex min-h-[80px] w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 font-mono text-xs"
      />
      <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
        JSON object
      </p>
    </div>
  );
}

function parseRecord(text: string): unknown {
  if (!text.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // 아직 JSON 이 아니다.
  }
  return text;
}

function toRecordText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

function toDisplay(v: unknown): string | number {
  if (v === undefined || v === null) return "";
  if (typeof v === "number") return v;
  if (typeof v === "string") return v;
  return String(v);
}
