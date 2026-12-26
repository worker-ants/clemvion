"use client";

import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils/cn";
import { useT } from "@/lib/i18n";
import { isValidIdOrName } from "./definition-edit";
import type { IdOption } from "./id-candidates";

/**
 * 절차집 편집 폼의 칸(CLE-SOP-BOOK-UI 「상세」 폼 편집 · 「ID 필드 드롭다운」).
 *
 * 칸마다 `data-field-path` 로 대상 안 경로를 달아 승인 검증 항목을 눌렀을 때 그 칸으로 옮겨 간다
 * (`locateIssue`). 다른 항목의 ID 를 고르는 칸은 드롭다운이고, 목록에 없는 값은 지우지 않고 에러 표시와
 * 함께 보인다. 저장은 되고 승인 검증이 「오류」로 알린다.
 *
 * `SelectField` · `NumberField` · `CheckboxField` 는 워크플로 편집기 설정 패널
 * (`components/editor/settings-panel/node-configs/shared.tsx`)에도 같은 이름이 있다. 그쪽은 노드 설정 칸이고
 * 경로 표시 · 승인 검증 연결이 없어 서로 바꿔 쓸 수 없다. 가져올 때 경로를 확인한다.
 */

/**
 * 칸이 반영하지 못한 입력(JSON 문법 오류 · 형식에 안 맞는 ID)을 편집 상태에 알리는 통로.
 * 그런 칸이 하나라도 있으면 저장을 막는다.
 */
export const FieldErrorContext = createContext<(fieldId: string, invalid: boolean) => void>(() => {});

/** 반영하지 못한 입력이 있는 동안 `FieldErrorContext` 에 알리고, 칸이 사라지면 거둔다. */
function useReportFieldError(invalid: boolean) {
  const fieldId = useId();
  const report = useContext(FieldErrorContext);
  useEffect(() => {
    report(fieldId, invalid);
  }, [report, fieldId, invalid]);
  useEffect(() => () => report(fieldId, false), [report, fieldId]);
}

const inputClass = "h-9";

/** 칸 한 줄. 라벨 · 입력 · 힌트 · 에러를 한 묶음으로 둔다. `notes` 는 에러 아래에 덧붙인다(승인 검증 항목). */
export function FieldRow({
  label,
  path,
  error,
  hint,
  notes,
  children,
}: {
  label: ReactNode;
  path: string;
  error?: string | null;
  hint?: string;
  notes?: ReactNode;
  children: (controlId: string, describedBy: string | undefined) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div
      data-field-path={path}
      tabIndex={-1}
      className="grid grid-cols-1 gap-1 rounded px-1 py-1 text-sm outline-none focus:ring-2 focus:ring-[hsl(var(--ring))] sm:grid-cols-[10rem_1fr] sm:gap-3"
    >
      <dt className="pt-2 text-xs text-[hsl(var(--muted-foreground))]">
        <label htmlFor={id}>{label}</label>
      </dt>
      <dd className="min-w-0 space-y-1">
        {children(id, describedBy)}
        {hint && (
          <p id={hintId} className="text-xs text-[hsl(var(--muted-foreground))]">
            {hint}
          </p>
        )}
        {error && (
          <p id={errorId} className="text-xs text-[hsl(var(--destructive))]">
            {error}
          </p>
        )}
        {notes}
      </dd>
    </div>
  );
}

export function TextField({
  label,
  path,
  value,
  onChange,
  multiline,
  mono,
  error,
  hint,
  placeholder,
  notes,
}: {
  label: string;
  path: string;
  value: unknown;
  onChange: (value: string) => void;
  multiline?: boolean;
  mono?: boolean;
  error?: string | null;
  hint?: string;
  placeholder?: string;
  notes?: ReactNode;
}) {
  const text = typeof value === "string" ? value : "";
  return (
    <FieldRow label={label} path={path} error={error} hint={hint} notes={notes}>
      {(id, describedBy) =>
        multiline ? (
          <textarea
            id={id}
            aria-describedby={describedBy}
            aria-invalid={error ? true : undefined}
            value={text}
            placeholder={placeholder}
            onChange={(event) => onChange(event.target.value)}
            rows={4}
            className={cn(
              "w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-[hsl(var(--ring))]",
              mono && "font-mono text-xs",
            )}
          />
        ) : (
          <Input
            id={id}
            aria-describedby={describedBy}
            aria-invalid={error ? true : undefined}
            value={text}
            placeholder={placeholder}
            onChange={(event) => onChange(event.target.value)}
            className={cn(inputClass, mono && "font-mono text-xs")}
          />
        )
      }
    </FieldRow>
  );
}

/**
 * 항목 ID 칸. 입력하는 동안은 화면에만 두고 칸을 벗어나거나 Enter 를 누를 때 반영한다. 반영할 때
 * 그 ID 를 가리키는 필드를 함께 바꿀지 물을 수 있도록(`onCommit`) 한 번에 한 번만 부른다.
 * 비우면 반영하지 않고 원래 값으로 되돌린다. 앞뒤 공백 · 100자 초과처럼 정의 형식에 맞지 않는 ID 는
 * 서버가 저장을 거절하므로 반영하지 않고 에러로 보이며 고칠 때까지 저장을 막는다. `validate` 는 저장은
 * 되지만 승인 검증이 막는 규칙(절차 ID 32자 ASCII)을 그 자리에서 보이는 데 쓴다.
 */
export function IdInputField({
  label,
  path,
  value,
  onCommit,
  validate,
  hint,
}: {
  label: string;
  path: string;
  value: string;
  /** 새 ID 를 반영한다. 취소하면 `revert` 를 불러 원래 값으로 되돌린다. */
  onCommit: (next: string, revert: () => void) => void;
  validate?: (text: string) => string | null;
  hint?: string;
}) {
  const t = useT();
  const [text, setText] = useState(value);
  const [synced, setSynced] = useState(value);
  if (value !== synced) {
    setSynced(value);
    setText(value);
  }
  const malformed = text !== "" && text !== value && !isValidIdOrName(text);
  useReportFieldError(malformed);
  const commit = () => {
    if (text === value || malformed) return;
    if (text === "") {
      setText(value);
      return;
    }
    onCommit(text, () => setText(value));
  };
  const error =
    text === ""
      ? t("procedureBooks.editor.idRequired")
      : malformed
        ? t("procedureBooks.editor.idInvalid")
        : (validate?.(text) ?? null);
  return (
    <FieldRow label={label} path={path} error={error} hint={hint}>
      {(id, describedBy) => (
        <Input
          id={id}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
          }}
          className={cn(inputClass, "font-mono text-xs")}
        />
      )}
    </FieldRow>
  );
}

export function NumberField({
  label,
  path,
  value,
  onChange,
  min,
  max,
}: {
  label: string;
  path: string;
  value: unknown;
  onChange: (value: number | undefined) => void;
  min?: number;
  max?: number;
}) {
  return (
    <FieldRow label={label} path={path}>
      {(id, describedBy) => (
        <Input
          id={id}
          aria-describedby={describedBy}
          type="number"
          min={min}
          max={max}
          value={typeof value === "number" ? value : ""}
          onChange={(event) => {
            const raw = event.target.value;
            onChange(raw === "" ? undefined : Number(raw));
          }}
          className={cn(inputClass, "w-32")}
        />
      )}
    </FieldRow>
  );
}

export function CheckboxField({
  label,
  path,
  checked,
  onChange,
  hint,
}: {
  label: string;
  path: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  hint?: string;
}) {
  return (
    <FieldRow label={label} path={path} hint={hint}>
      {(id, describedBy) => (
        <input
          id={id}
          aria-describedby={describedBy}
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          className="mt-2 h-4 w-4"
        />
      )}
    </FieldRow>
  );
}

/** 정해진 값 가운데 고르는 칸(`automation` · `type` · `access` 등). */
export function SelectField({
  label,
  path,
  value,
  options,
  onChange,
  emptyLabel,
  optionLabel,
  hint,
  notes,
}: {
  label: string;
  path: string;
  value: unknown;
  options: readonly string[];
  onChange: (value: string | undefined) => void;
  /** 주면 맨 위에 빈 선택지를 두고 고르면 키를 지운다(기본값이 있는 선택 키). */
  emptyLabel?: string;
  /** 주면 선택지를 값 대신 이 이름으로 보인다. */
  optionLabel?: (value: string) => string;
  hint?: string;
  notes?: ReactNode;
}) {
  const current = typeof value === "string" ? value : "";
  return (
    <FieldRow label={label} path={path} hint={hint} notes={notes}>
      {(id, describedBy) => (
        <NativeSelect
          id={id}
          aria-describedby={describedBy}
          value={current}
          onChange={(event) => onChange(event.target.value || undefined)}
          className="w-48 font-mono text-xs"
        >
          {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
          {current && !options.includes(current) && <option value={current}>{current}</option>}
          {options.map((item) => (
            <option key={item} value={item}>
              {optionLabel ? optionLabel(item) : item}
            </option>
          ))}
        </NativeSelect>
      )}
    </FieldRow>
  );
}

function isUnknown(value: string, options: IdOption[]): boolean {
  return value !== "" && !options.some((item) => item.value === value);
}

/** ID 드롭다운. 목록에 없는 지금 값은 지우지 않고 「목록에 없음」으로 남긴다. */
export function IdSelect({
  id,
  value,
  options,
  onChange,
  allowEmpty,
  emptyLabel,
  describedBy,
  ariaLabel,
  className,
}: {
  id?: string;
  value: string;
  options: IdOption[];
  onChange: (value: string | undefined) => void;
  allowEmpty?: boolean;
  /** `allowEmpty` 의 빈 선택지 글. 주지 않으면 「(없음)」 이다. */
  emptyLabel?: string;
  describedBy?: string;
  ariaLabel?: string;
  className?: string;
}) {
  const t = useT();
  const unknown = isUnknown(value, options);
  return (
    <NativeSelect
      id={id}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      aria-invalid={unknown ? true : undefined}
      value={value}
      onChange={(event) => onChange(event.target.value || undefined)}
      className={cn(
        "font-mono text-xs",
        unknown && "border-[hsl(var(--destructive))] text-[hsl(var(--destructive))]",
        className,
      )}
    >
      {(allowEmpty || value === "") && (
        <option value="">
          {allowEmpty ? (emptyLabel ?? t("procedureBooks.editor.none")) : t("procedureBooks.editor.choose")}
        </option>
      )}
      {unknown && <option value={value}>{t("procedureBooks.editor.notInList", { value })}</option>}
      {options.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </NativeSelect>
  );
}

export function IdSelectField({
  label,
  path,
  value,
  options,
  onChange,
  allowEmpty,
  emptyLabel,
  unknownError,
  error,
  notes,
}: {
  label: string;
  path: string;
  value: unknown;
  options: IdOption[];
  onChange: (value: string | undefined) => void;
  allowEmpty?: boolean;
  emptyLabel?: string;
  /** 목록에 없는 값에 붙일 에러. 주지 않으면 승인 검증이 알려 준다는 글이다. */
  unknownError?: string;
  error?: string | null;
  notes?: ReactNode;
}) {
  const t = useT();
  const current = typeof value === "string" ? value : "";
  const unknown = isUnknown(current, options) ? (unknownError ?? t("procedureBooks.editor.unknownId")) : null;
  return (
    <FieldRow label={label} path={path} error={error ?? unknown} notes={notes}>
      {(id, describedBy) => (
        <IdSelect
          id={id}
          value={current}
          options={options}
          onChange={onChange}
          allowEmpty={allowEmpty}
          emptyLabel={emptyLabel}
          describedBy={describedBy}
          className="max-w-md"
        />
      )}
    </FieldRow>
  );
}

/** 여러 ID 를 고르는 칸(`next` · `guides` · `idempotencyKey`). 순서를 지킨다. */
export function IdMultiField({
  label,
  path,
  values,
  options,
  onChange,
  unknownError,
}: {
  label: string;
  path: string;
  values: unknown;
  options: IdOption[];
  onChange: (values: string[]) => void;
  /** 목록에 없는 값에 붙일 에러. 주지 않으면 승인 검증이 알려 준다는 글이다. */
  unknownError?: string;
}) {
  const t = useT();
  const list = Array.isArray(values) ? values.filter((item): item is string => typeof item === "string") : [];
  const remaining = options.filter((item) => !list.includes(item.value));
  const hasUnknown = list.some((item) => isUnknown(item, options));
  return (
    <FieldRow label={label} path={path} error={hasUnknown ? (unknownError ?? t("procedureBooks.editor.unknownId")) : null}>
      {(id, describedBy) => (
        <div className="space-y-1.5">
          {list.length > 0 && (
            <ul className="flex flex-wrap gap-1">
              {list.map((item, index) => {
                const unknown = isUnknown(item, options);
                return (
                  <li
                    key={`${item}-${index}`}
                    className={cn(
                      "inline-flex items-center gap-1 rounded bg-[hsl(var(--muted))] px-1.5 py-0.5 font-mono text-[11px]",
                      unknown && "text-[hsl(var(--destructive))] ring-1 ring-[hsl(var(--destructive))]",
                    )}
                  >
                    {item}
                    <button
                      type="button"
                      aria-label={t("procedureBooks.editor.removeValue", { value: item })}
                      onClick={() => onChange(list.filter((_, i) => i !== index))}
                      className="rounded hover:bg-[hsl(var(--background))]"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <NativeSelect
            id={id}
            aria-describedby={describedBy}
            value=""
            disabled={remaining.length === 0}
            onChange={(event) => {
              if (event.target.value) onChange([...list, event.target.value]);
            }}
            className="max-w-md font-mono text-xs"
          >
            <option value="">{t("procedureBooks.editor.addValue")}</option>
            {remaining.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}
    </FieldRow>
  );
}

function listText(values: unknown): string {
  return Array.isArray(values) ? values.filter((item) => typeof item === "string").join(", ") : "";
}

/** 자유 문자열 목록(`properties` · `requiredRoles` · `acl.roles` · 열거 값). 쉼표로 나눠 쓰고 칸을 벗어날 때 반영한다. */
export function StringListField({
  label,
  path,
  values,
  onChange,
}: {
  label: string;
  path: string;
  values: unknown;
  onChange: (values: string[]) => void;
}) {
  const t = useT();
  const current = listText(values);
  const [text, setText] = useState(current);
  const [synced, setSynced] = useState(current);
  if (current !== synced) {
    setSynced(current);
    setText(current);
  }
  const commit = () => {
    const next = text
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (next.join(", ") !== current) onChange(next);
    setText(next.join(", "));
  };
  return (
    <FieldRow label={label} path={path} hint={t("procedureBooks.editor.listHint")}>
      {(id, describedBy) => (
        <Input
          id={id}
          aria-describedby={describedBy}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onBlur={commit}
          className={cn(inputClass, "font-mono text-xs")}
        />
      )}
    </FieldRow>
  );
}

function pretty(value: unknown): string {
  return value === undefined ? "" : JSON.stringify(value, null, 2);
}

/**
 * JSON 편집 칸. 조건식(JSONLogic) 같은 자유 구조를 고친다. 문법 오류는 그 자리에서 보이고 오류가 있는
 * 동안 저장을 막는다. 비우면 선택 키는 지우고 필수 키는 오류로 본다.
 */
export function JsonField({
  label,
  path,
  value,
  onChange,
  required,
  rows = 4,
  hint,
  notes,
}: {
  label: ReactNode;
  path: string;
  value: unknown;
  onChange: (value: unknown) => void;
  required?: boolean;
  rows?: number;
  /** 주면 기본 안내(「JSON 으로 써요」) 대신 보인다. */
  hint?: string;
  notes?: ReactNode;
}) {
  const t = useT();
  const current = pretty(value);
  const [text, setText] = useState(current);
  const [synced, setSynced] = useState(current);
  const [error, setError] = useState<string | null>(null);
  if (current !== synced) {
    setSynced(current);
    setText(current);
    setError(null);
  }
  useReportFieldError(error !== null);

  const handleChange = (next: string) => {
    setText(next);
    if (next.trim() === "") {
      if (required) {
        setError(t("procedureBooks.editor.jsonRequired"));
        return;
      }
      setError(null);
      setSynced("");
      onChange(undefined);
      return;
    }
    try {
      const parsed: unknown = JSON.parse(next);
      setError(null);
      setSynced(pretty(parsed));
      onChange(parsed);
    } catch (cause) {
      setError(
        t("procedureBooks.editor.jsonInvalid", {
          message: cause instanceof Error ? cause.message : String(cause),
        }),
      );
    }
  };

  return (
    <FieldRow label={label} path={path} error={error} hint={hint ?? t("procedureBooks.editor.jsonHint")} notes={notes}>
      {(id, describedBy) => (
        <textarea
          id={id}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          value={text}
          onChange={(event) => handleChange(event.target.value)}
          rows={rows}
          spellCheck={false}
          className={cn(
            "w-full rounded-md border bg-transparent px-2 py-1.5 font-mono text-[11px] leading-relaxed focus:outline-none focus:ring-1 focus:ring-[hsl(var(--ring))]",
            error ? "border-[hsl(var(--destructive))]" : "border-[hsl(var(--input))]",
          )}
        />
      )}
    </FieldRow>
  );
}

function recordEntries(value: unknown): [string, string][] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).map(([key, item]) => [
    key,
    typeof item === "string" ? item : JSON.stringify(item),
  ]);
}

/**
 * 키 → 값 매핑(`params`). 키는 그 계약의 입력 필드, 값은 그 절차의 필요한 값 이름과 `$principal.userId`
 * 가운데서 고른다. 목록에 없는 키 · 값은 에러 표시와 함께 남긴다.
 */
export function ParamsField({
  label,
  path,
  value,
  keyOptions,
  valueOptions,
  onChange,
}: {
  label: string;
  path: string;
  value: unknown;
  keyOptions: IdOption[];
  valueOptions: IdOption[];
  onChange: (value: Record<string, string>) => void;
}) {
  const t = useT();
  const entries = recordEntries(value);
  const used = new Set(entries.map(([key]) => key));
  const freeKeys = keyOptions.filter((item) => !used.has(item.value));
  const hasUnknown = entries.some(
    ([key, item]) => isUnknown(key, keyOptions) || isUnknown(item, valueOptions),
  );
  const write = (next: [string, string][]) => onChange(Object.fromEntries(next));
  return (
    <FieldRow label={label} path={path} error={hasUnknown ? t("procedureBooks.editor.unknownId") : null}>
      {(id) => (
        <div className="space-y-1.5" id={id}>
          {entries.map(([key, item], index) => (
            <div key={`${key}-${index}`} className="flex items-center gap-1.5">
              <IdSelect
                ariaLabel={t("procedureBooks.editor.paramKey", { key })}
                value={key}
                options={keyOptions.filter((option) => option.value === key || !used.has(option.value))}
                onChange={(nextKey) => {
                  if (!nextKey) return;
                  write(entries.map((entry, i) => (i === index ? [nextKey, entry[1]] : entry)));
                }}
                className="w-40"
              />
              <span className="text-xs text-[hsl(var(--muted-foreground))]">←</span>
              <IdSelect
                ariaLabel={t("procedureBooks.editor.paramValue", { key })}
                value={item}
                options={valueOptions}
                onChange={(nextValue) =>
                  write(entries.map((entry, i) => (i === index ? [entry[0], nextValue ?? ""] : entry)))
                }
                className="w-48"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t("procedureBooks.editor.removeValue", { value: key })}
                onClick={() => write(entries.filter((_, i) => i !== index))}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={freeKeys.length === 0}
            onClick={() => write([...entries, [freeKeys[0].value, valueOptions[0]?.value ?? ""]])}
          >
            <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
            {t("procedureBooks.editor.addParam")}
          </Button>
        </div>
      )}
    </FieldRow>
  );
}
