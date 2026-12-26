"use client";

import { useId, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { useT } from "@/lib/i18n";
import { translateProcedureBookCheckIssue } from "@/lib/i18n/procedure-book-check-labels";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { cn } from "@/lib/utils/cn";
import {
  choiceFromKey,
  choiceKey,
  choiceValue,
  issuesAt,
  isKnownPath,
  readValue,
  type MappingRow,
  type OperationFieldType,
} from "./binding-model";
import { FieldRow, JsonField } from "./form-fields";

/**
 * 바인딩 편집기의 칸(CLE-SOP-BOOK-UI 「바인딩 편집기」). 값 식 고르기 · 입력 매핑 행 · 응답 경로 칸과
 * 칸 아래에 붙이는 승인 검증 항목이다. 바인딩이 맞는지는 서버 승인 검증이 판정하고 그 결과를 칸 아래에 보인다.
 */

const invalidClass = "border-[hsl(var(--destructive))] text-[hsl(var(--destructive))]";

/** 승인 검증 항목을 칸 아래에 보인다. 오류는 빨강, 경고는 노랑이다. */
export function IssueNotes({ issues }: { issues: readonly ProcedureBookCheckIssue[] }) {
  const locale = useLocaleStore((s) => s.locale);
  if (issues.length === 0) return null;
  return (
    <ul className="space-y-0.5">
      {issues.map((issue, index) => (
        <li
          key={`${issue.code}-${index}`}
          className={cn(
            "text-xs",
            issue.severity === "error" ? "text-[hsl(var(--destructive))]" : "text-amber-600 dark:text-amber-400",
          )}
        >
          {translateProcedureBookCheckIssue(issue, locale)}
        </li>
      ))}
    </ul>
  );
}

/**
 * 편집기 안의 묶음(입력 매핑 · 출력 매핑 · 소유자 확인 · HTTP 요청). `path` 를 주면 그 경로를 가리키는 승인 검증
 * 항목(필수 입력 누락처럼 칸 하나에 붙지 않는 것)을 제목 아래에 보이고, 검증 항목을 누르면 이 묶음으로 간다.
 */
export function BindingSection({
  title,
  path,
  hint,
  issues,
  children,
}: {
  title: string;
  path?: string;
  hint?: string;
  issues?: readonly ProcedureBookCheckIssue[];
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <div
      role="group"
      aria-labelledby={headingId}
      data-field-path={path}
      tabIndex={path ? -1 : undefined}
      className="space-y-1 rounded border-t border-[hsl(var(--border))] pt-2 outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
    >
      <p id={headingId} className="px-1 text-xs font-medium">
        {title}
      </p>
      {hint && <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">{hint}</p>}
      {path && issues && (
        <div className="px-1">
          <IssueNotes issues={issuesAt(issues, path, true)} />
        </div>
      )}
      {children}
    </div>
  );
}

/** 「직접 입력」을 처음 고를 때의 리터럴. 선택형 필드는 첫 선택지다. */
function initialLiteral(type: OperationFieldType | undefined, enumValues: readonly string[] | undefined): string {
  if (enumValues && enumValues.length > 0) return enumValues[0];
  return type === "boolean" ? "true" : "";
}

/** 리터럴 글자 칸. 숫자 필드에 `1.` 처럼 쓰는 도중의 글자를 지키려고 화면 글자를 따로 둔다. */
function TextLiteral({
  label,
  type,
  text,
  multiline,
  onChange,
}: {
  label: string;
  type: OperationFieldType | undefined;
  text: string;
  multiline: boolean;
  onChange: (value: unknown) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(text);
  const [synced, setSynced] = useState(text);
  if (text !== synced) {
    setSynced(text);
    setDraft(text);
  }
  const write = (next: string) => {
    const stored = choiceValue({ mode: "literal", text: next }, type);
    const back = readValue(stored);
    setDraft(next);
    setSynced(back.mode === "literal" ? back.text : "");
    onChange(stored);
  };
  const shared = { "aria-label": label, title: t("procedureBooks.binding.literalHint"), value: draft };
  if (multiline) {
    return (
      <textarea
        {...shared}
        onChange={(event) => write(event.target.value)}
        rows={6}
        className="w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-xs focus:outline-none focus:ring-1 focus:ring-[hsl(var(--ring))]"
      />
    );
  }
  return <Input {...shared} onChange={(event) => write(event.target.value)} className="h-9 w-48 font-mono text-xs" />;
}

/** 리터럴 값. 선택형 · 불리언 필드는 선택지에서 고르고 나머지는 직접 쓴다. */
function LiteralInput({
  field,
  type,
  enumValues,
  text,
  multiline,
  onChange,
}: {
  field: string;
  type: OperationFieldType | undefined;
  enumValues: readonly string[] | undefined;
  text: string;
  multiline: boolean;
  onChange: (value: unknown) => void;
}) {
  const t = useT();
  const label = t("procedureBooks.binding.literalOf", { field });
  const choices = enumValues && enumValues.length > 0 ? enumValues : type === "boolean" ? ["true", "false"] : null;
  if (!choices) return <TextLiteral label={label} type={type} text={text} multiline={multiline} onChange={onChange} />;
  const unknown = !choices.includes(text);
  return (
    <NativeSelect
      aria-label={label}
      aria-invalid={unknown ? true : undefined}
      value={text}
      onChange={(event) => onChange(choiceValue({ mode: "literal", text: event.target.value }, type))}
      className={cn("w-40 font-mono text-xs", unknown && invalidClass)}
    >
      {unknown && <option value={text}>{t("procedureBooks.editor.notInList", { value: text })}</option>}
      {choices.map((item) => (
        <option key={item} value={item}>
          {item}
        </option>
      ))}
    </NativeSelect>
  );
}

const JSON_OPTION = "json";

/**
 * 값 식 하나를 고르는 칸. 계약 입력(`$input.<필드>`) · `$principal.userId` · 리터럴 가운데 고르고 「매핑 안 함」은
 * 키를 지운다. `allowPrincipal` 이 거짓(MakeShop · 사전 조회 입력)이면 `$principal.userId` 를, `allowLiteral` 이
 * 거짓(사전 조회 입력)이면 리터럴을 후보에 두지 않는다. 이미 적힌 값은 지우지 않고 그대로 보인다. `multiline` 이면
 * 리터럴을 여러 줄로 쓴다(이메일 본문). `allowJson` 이면 「JSON 값」도 후보에 둔다. 고르면 빈 배열이 되고 그때부터
 * {@link ParamMappingRows} 가 JSON 칸으로 그린다.
 */
export function ValueExpressionInput({
  id,
  describedBy,
  field,
  type,
  enumValues,
  value,
  inputFields,
  allowPrincipal,
  allowLiteral = true,
  allowJson = false,
  multiline = false,
  onChange,
}: {
  id?: string;
  describedBy?: string;
  field: string;
  type?: OperationFieldType;
  enumValues?: readonly string[];
  value: unknown;
  inputFields: readonly string[];
  allowPrincipal: boolean;
  allowLiteral?: boolean;
  allowJson?: boolean;
  multiline?: boolean;
  onChange: (value: unknown) => void;
}) {
  const t = useT();
  const choice = readValue(value);
  const key = choiceKey(choice);
  const missingInput = choice.mode === "input" && !inputFields.includes(choice.field);
  const blockedPrincipal = choice.mode === "principal" && !allowPrincipal;
  const invalid = missingInput || blockedPrincipal;

  const pick = (next: string) => {
    if (next === JSON_OPTION) {
      onChange([]);
      return;
    }
    const picked = choiceFromKey(next, initialLiteral(type, enumValues));
    onChange(picked.mode === "none" ? undefined : choiceValue(picked, type));
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <NativeSelect
        id={id}
        aria-label={t("procedureBooks.binding.valueOf", { field })}
        aria-describedby={describedBy}
        aria-invalid={invalid ? true : undefined}
        value={key}
        onChange={(event) => pick(event.target.value)}
        className={cn("w-56 font-mono text-xs", invalid && invalidClass)}
      >
        <option value="">{t("procedureBooks.binding.valueNone")}</option>
        {missingInput && choice.mode === "input" && (
          <option value={key}>{t("procedureBooks.binding.valueInputMissing", { field: choice.field })}</option>
        )}
        {inputFields.map((name) => (
          <option key={name} value={choiceKey({ mode: "input", field: name })}>
            {t("procedureBooks.binding.valueInput", { field: name })}
          </option>
        ))}
        {(allowPrincipal || blockedPrincipal) && (
          <option value={choiceKey({ mode: "principal" })}>
            {blockedPrincipal ? t("procedureBooks.binding.valuePrincipalBlocked") : t("procedureBooks.binding.valuePrincipal")}
          </option>
        )}
        {(allowLiteral || choice.mode === "literal") && <option value={choiceKey({ mode: "literal", text: "" })}>{t("procedureBooks.binding.valueLiteral")}</option>}
        {allowJson && <option value={JSON_OPTION}>{t("procedureBooks.binding.valueJson")}</option>}
      </NativeSelect>
      {choice.mode === "literal" && (
        <LiteralInput field={field} type={type} enumValues={enumValues} text={choice.text} multiline={multiline} onChange={onChange} />
      )}
    </div>
  );
}

/** 입력 매핑 행의 라벨. 필드 이름과 필수 · 경로 입력 · 모르는 입력 표시다. */
function MappingLabel({ row, unknownLabel }: { row: MappingRow; unknownLabel?: string }) {
  const t = useT();
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span className="font-mono text-[hsl(var(--foreground))]">{row.name}</span>
      {row.required && <Badge variant="warning">{t("procedureBooks.binding.required")}</Badge>}
      {row.pathInput && <Badge variant="outline">{t("procedureBooks.binding.pathInput")}</Badge>}
      {!row.known && <Badge variant="destructive">{unknownLabel ?? t("procedureBooks.binding.unknownField")}</Badge>}
      {row.type && <span className="font-mono text-[10px]">{row.type}</span>}
    </span>
  );
}

/**
 * 입력 매핑 행들. 단일 값 입력은 값 식 하나를 고르고, 배열 · 객체 입력은 JSON 값으로 적는다(잎마다 값 식).
 * 「매핑 안 함」을 고르거나 JSON 칸을 비우면 그 키를 지운다.
 */
export function ParamMappingRows({
  rows,
  basePath,
  inputFields,
  allowPrincipal,
  allowLiteral = true,
  allowJson = false,
  unknownLabel,
  issues,
  onChange,
}: {
  rows: readonly MappingRow[];
  basePath: string;
  inputFields: readonly string[];
  allowPrincipal: boolean;
  allowLiteral?: boolean;
  /** 입력의 종류를 모르는 표(워크플로우 파라미터)에서 배열 · 객체를 고를 수 있게 한다. */
  allowJson?: boolean;
  /** 모르는 입력에 붙일 글. 주지 않으면 operation 에 없는 입력이라고 적는다. */
  unknownLabel?: string;
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (name: string, value: unknown) => void;
}) {
  const t = useT();
  return (
    <>
      {rows.map((row) => {
        const path = `${basePath}.${row.name}`;
        const notes = <IssueNotes issues={issuesAt(issues, path)} />;
        if (row.structured) {
          return (
            <JsonField
              key={row.name}
              label={<MappingLabel row={row} unknownLabel={unknownLabel} />}
              path={path}
              value={row.value}
              onChange={(next) => onChange(row.name, next)}
              hint={row.description ? `${t("procedureBooks.binding.structuredHint")} · ${row.description}` : t("procedureBooks.binding.structuredHint")}
              notes={notes}
            />
          );
        }
        return (
          <FieldRow key={row.name} label={<MappingLabel row={row} unknownLabel={unknownLabel} />} path={path} hint={row.description} notes={notes}>
            {(id, describedBy) => (
              <ValueExpressionInput
                id={id}
                describedBy={describedBy}
                field={row.name}
                type={row.type}
                enumValues={row.enum}
                value={row.value}
                inputFields={inputFields}
                allowPrincipal={allowPrincipal}
                allowLiteral={allowLiteral}
                allowJson={allowJson}
                onChange={(next) => onChange(row.name, next)}
              />
            )}
          </FieldRow>
        );
      })}
    </>
  );
}

/** 이름을 적어 입력 매핑 행을 더하는 칸(HTTP 쿼리 · MCP 인자). 이미 있는 이름은 더하지 않는다. */
export function AddNameField({
  label,
  buttonLabel,
  taken,
  onAdd,
}: {
  label: string;
  buttonLabel: string;
  taken: readonly string[];
  onAdd: (name: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const name = draft.trim();
  const add = () => {
    if (!name || taken.includes(name)) return;
    onAdd(name);
    setDraft("");
  };
  return (
    <div className="flex items-center gap-1.5 px-1">
      <Input
        aria-label={label}
        placeholder={label}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        }}
        className="h-8 w-48 font-mono text-xs"
      />
      <Button type="button" variant="outline" size="sm" onClick={add} disabled={name === ""}>
        <Plus className="h-3.5 w-3.5" aria-hidden />
        {buttonLabel}
      </Button>
    </div>
  );
}

/**
 * 응답 경로 칸. 후보(응답 필드 목록 · 응답 예시의 경로)에서 고르거나 직접 쓴다. 후보에 없는 경로는 「확인 안 된
 * 경로」로 표시한다. 후보가 없는 operation(1단계 MakeShop)은 적힌 경로가 모두 이 표시를 받는다.
 */
export function ResponsePathField({
  label,
  path,
  value,
  candidates,
  issues,
  onChange,
  disabled,
  extra,
}: {
  label: ReactNode;
  path: string;
  value: unknown;
  candidates: readonly string[];
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (value: string) => void;
  disabled?: boolean;
  extra?: ReactNode;
}) {
  const t = useT();
  const listId = useId();
  const text = typeof value === "string" ? value : "";
  const unverified = text !== "" && !isKnownPath(text, candidates);
  return (
    <FieldRow
      label={label}
      path={path}
      notes={
        <>
          {unverified && (
            <p className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
              <Badge variant="warning">{t("procedureBooks.binding.unverifiedPath")}</Badge>
              <span>{t("procedureBooks.binding.unverifiedPathHint")}</span>
            </p>
          )}
          <IssueNotes issues={issuesAt(issues, path)} />
        </>
      }
    >
      {(id, describedBy) => (
        <div className="flex items-center gap-1.5">
          <Input
            id={id}
            aria-describedby={describedBy}
            list={candidates.length > 0 ? listId : undefined}
            value={text}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
            className="h-9 max-w-md font-mono text-xs"
          />
          {candidates.length > 0 && (
            <datalist id={listId}>
              {candidates.map((candidate) => (
                <option key={candidate} value={candidate} />
              ))}
            </datalist>
          )}
          {extra}
        </div>
      )}
    </FieldRow>
  );
}
