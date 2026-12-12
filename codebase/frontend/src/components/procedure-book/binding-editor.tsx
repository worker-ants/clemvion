"use client";

import { useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { ProcedureBookCheckIssue, ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { useLocale, useT } from "@/lib/i18n";
import { readCafe24Extras, resolveCafe24OperationLabel } from "@/lib/node-definitions/cafe24-extras";
import { readMakeshopExtras, resolveMakeshopOperationLabel } from "@/lib/node-definitions/makeshop-extras";
import { useNodeDefinitionsStore } from "@/lib/node-definitions";
import { collectionItems } from "./definition-edit";
import { isRecord } from "./definition-model";
import {
  BINDING_SERVICES,
  HTTP_METHODS,
  contractFieldNames,
  exampleListPaths,
  examplePaths,
  filterOperationGroups,
  findOperation,
  issuesAt,
  mappingRows,
  operationGroups,
  ownerCheckParams,
  pathPlaceholders,
  putKey,
  rowItemPaths,
  rowsFieldCandidates,
  serviceIssues,
  setParam,
  switchOperation,
  switchService,
  type Binding,
  type BindingOperation,
  type BindingService,
  type MappingRow,
  type OperationGroup,
} from "./binding-model";
import { BindingSection, IssueNotes, ParamMappingRows, ResponsePathField } from "./binding-fields";
import { FieldRow, IdSelectField, JsonField, TextField } from "./form-fields";
import { ownerCheckToolOptions } from "./id-candidates";
import { useFieldLabels } from "./editor-parts";

/**
 * 도구 계약의 바인딩 편집기(CLE-SOP-BOOK-UI 「바인딩 편집기」, 형식은 CLE-SOP-BOOK-SCHEMA 「바인딩」).
 *
 * 서비스 유형을 고르고 Cafe24 · MakeShop 은 operation 과 입력 매핑을, HTTP 는 요청 칸을 채운다. 출력 매핑 ·
 * 목록 매핑 · 소유자 확인은 셋이 같다. 바인딩이 맞는지는 서버 승인 검증(「바인딩 검사」)이 판정하고 그 항목을
 * 해당 칸 아래에 보인다. 화면은 규칙을 따로 갖지 않고 고를 수 없는 것(MakeShop 의 고객 ID · 소유자 확인,
 * 쓰기 계약의 응답 경로 소유자 확인)만 후보에서 뺀다.
 */
export function BindingEditor({
  definition,
  tool,
  issues,
  onChange,
}: {
  definition: ProcedureBookDefinition;
  tool: Record<string, unknown>;
  /** 이 계약의 승인 검증 항목. */
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (binding: Binding | undefined) => void;
}) {
  const t = useT();
  const { label } = useFieldLabels();
  const binding = isRecord(tool.binding) ? tool.binding : undefined;
  const service = BINDING_SERVICES.find((item) => item === binding?.service);
  const inputFields = contractFieldNames(tool.input);
  const { groups, status } = useOperationCatalog(service);
  const operation = findOperation(groups, binding?.operation);
  const update = (key: string, value: unknown) => {
    if (binding) onChange(putKey(binding, key, value));
  };

  return (
    <BindingSection title={label("binding")} path="binding" issues={issues}>
      <FieldRow
        label={t("procedureBooks.binding.service")}
        path="binding.service"
        hint={binding ? t("procedureBooks.binding.serviceChangeHint") : undefined}
        notes={
          <>
            {service === "makeshop" && <p className="text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.makeshopLimit")}</p>}
            <IssueNotes issues={serviceIssues(issues)} />
          </>
        }
      >
        {(id, describedBy) => (
          <NativeSelect
            id={id}
            aria-describedby={describedBy}
            value={service ?? ""}
            onChange={(event) => {
              const next = BINDING_SERVICES.find((item) => item === event.target.value);
              onChange(switchService(binding, next, tool.type));
            }}
            className="max-w-md font-mono text-xs"
          >
            <option value="">{t("procedureBooks.binding.noBinding")}</option>
            {BINDING_SERVICES.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </NativeSelect>
        )}
      </FieldRow>
      {binding && service && service !== "http" && (
        <>
          <OperationPicker
            service={service}
            value={binding.operation}
            operation={operation}
            groups={groups}
            status={status}
            issues={issues}
            onChange={(id) => onChange(switchOperation(binding, findOperation(groups, id), id))}
          />
          <BindingSection title={t("procedureBooks.binding.params")} path="binding.params" issues={issues}>
            <OperationParams
              operation={operation}
              params={binding.params}
              inputFields={inputFields}
              allowPrincipal={service !== "makeshop"}
              issues={issues}
              onChange={(next) => update("params", next)}
            />
          </BindingSection>
        </>
      )}
      {binding && service === "http" && <HttpRequest binding={binding} inputFields={inputFields} issues={issues} onChange={onChange} />}
      {binding && service && (
        <>
          <OutputMapping tool={tool} binding={binding} operation={operation} issues={issues} onChange={onChange} />
          <OwnerCheck
            definition={definition}
            tool={tool}
            binding={binding}
            service={service}
            operation={operation}
            inputFields={inputFields}
            issues={issues}
            onChange={onChange}
          />
        </>
      )}
    </BindingSection>
  );
}

type CatalogStatus = "loading" | "ready" | "error";

/** 서비스의 operation 목록. 노드 정의 API 의 부가 정보를 읽는다(처음 열 때 한 번 불러온다). */
function useOperationCatalog(service: BindingService | undefined): { groups: OperationGroup[]; status: CatalogStatus } {
  const locale = useLocale();
  const load = useNodeDefinitionsStore((state) => state.load);
  const storeStatus = useNodeDefinitionsStore((state) => state.status);
  // 부가 정보는 스토어 스냅숏에서 읽으므로 정의가 바뀔 때 다시 그리도록 구독한다.
  const definitions = useNodeDefinitionsStore((state) => state.definitions);
  const needsCatalog = service === "cafe24" || service === "makeshop";
  useEffect(() => {
    if (needsCatalog) void load();
  }, [needsCatalog, load]);
  const groups = useMemo(() => {
    void definitions;
    if (service === "cafe24") {
      return operationGroups(readCafe24Extras(), (key) => resolveCafe24OperationLabel(locale, key));
    }
    if (service === "makeshop") {
      return operationGroups(readMakeshopExtras(), (key) => resolveMakeshopOperationLabel(locale, key));
    }
    return [];
  }, [service, locale, definitions]);
  const status: CatalogStatus = storeStatus === "error" ? "error" : storeStatus === "ready" ? "ready" : "loading";
  return { groups, status };
}

function resourceLabel(t: ReturnType<typeof useT>, service: BindingService, resource: string): string {
  const key = service === "cafe24" ? "cafe24Resources" : "makeshopResources";
  const path = `nodeConfigs.integration.${key}.${resource}` as Parameters<typeof t>[0];
  const label = t(path);
  return label === path ? resource : label;
}

/** operation 고르기. 검색어로 줄이고 리소스별로 묶어 보이며 고른 것의 부수효과 · 별도 승인 여부를 표시한다. */
function OperationPicker({
  service,
  value,
  operation,
  groups,
  status,
  issues,
  onChange,
}: {
  service: BindingService;
  value: unknown;
  operation: BindingOperation | undefined;
  groups: OperationGroup[];
  status: CatalogStatus;
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (id: string | undefined) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const current = typeof value === "string" ? value : "";
  const visible = filterOperationGroups(groups, query);
  const visibleIds = new Set(visible.flatMap((group) => group.operations.map((op) => op.id)));
  const loaded = status === "ready" && groups.length > 0;

  return (
    <FieldRow
      label={t("procedureBooks.binding.operation")}
      path="binding.operation"
      notes={
        <>
          {status === "loading" && <p className="text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.operationLoading")}</p>}
          {status === "error" && <p className="text-xs text-[hsl(var(--destructive))]">{t("procedureBooks.binding.operationLoadFailed")}</p>}
          {loaded && query.trim() !== "" && visible.length === 0 && (
            <p className="text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.operationNoMatch")}</p>
          )}
          {operation && (
            <div className="flex flex-wrap items-center gap-1 text-xs text-[hsl(var(--muted-foreground))]">
              <Badge variant={operation.effect === "write" ? "warning" : "outline"}>
                {operation.effect === "write" ? t("procedureBooks.binding.effectWrite") : t("procedureBooks.binding.effectRead")}
              </Badge>
              {operation.restricted && (
                <Badge variant="warning" title={t("procedureBooks.binding.restrictedHint")}>
                  {t("procedureBooks.binding.restricted")}
                </Badge>
              )}
              {operation.description && <span>{operation.description}</span>}
            </div>
          )}
          <IssueNotes issues={issuesAt(issues, "binding.operation")} />
        </>
      }
    >
      {(id, describedBy) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Input
            type="search"
            aria-label={t("procedureBooks.binding.operationSearch")}
            placeholder={t("procedureBooks.binding.operationSearchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            disabled={!loaded}
            className="h-9 w-56 text-xs"
          />
          <NativeSelect
            id={id}
            aria-describedby={describedBy}
            aria-invalid={current !== "" && loaded && !operation ? true : undefined}
            value={current}
            onChange={(event) => onChange(event.target.value || undefined)}
            className="max-w-md font-mono text-xs"
          >
            <option value="">{t("procedureBooks.binding.none")}</option>
            {current !== "" && !visibleIds.has(current) && (
              <option value={current}>
                {operation ? `${operation.label} (${operation.id})` : t("procedureBooks.editor.notInList", { value: current })}
              </option>
            )}
            {visible.map((group) => (
              <optgroup key={group.resource} label={resourceLabel(t, service, group.resource)}>
                {group.operations.map((op) => (
                  <option key={op.id} value={op.id}>
                    {`${op.label} (${op.id})${op.effect === "write" ? " · " + t("procedureBooks.binding.effectWrite") : ""}${op.restricted ? " · " + t("procedureBooks.binding.restricted") : ""}`}
                  </option>
                ))}
              </optgroup>
            ))}
          </NativeSelect>
        </div>
      )}
    </FieldRow>
  );
}

/** Cafe24 · MakeShop 의 입력 매핑 표. */
function OperationParams({
  operation,
  params,
  inputFields,
  allowPrincipal,
  issues,
  onChange,
}: {
  operation: BindingOperation | undefined;
  params: unknown;
  inputFields: readonly string[];
  allowPrincipal: boolean;
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (params: Record<string, unknown>) => void;
}) {
  const t = useT();
  const rows = mappingRows(operation, params);
  return (
    <>
      {!operation && rows.length === 0 && (
        <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.paramsNeedOperation")}</p>
      )}
      {operation && rows.length === 0 && <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.paramsNone")}</p>}
      <ParamMappingRows
        rows={rows}
        basePath="binding.params"
        inputFields={inputFields}
        allowPrincipal={allowPrincipal}
        issues={issues}
        onChange={(name, value) => onChange(setParam(params, name, value))}
      />
    </>
  );
}

function plainRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/** 값 식 행. `names` 는 늘 보일 이름이고 `values` 에만 있는 키는 모르는 행으로 뒤에 붙인다. */
function expressionRows(names: readonly string[], values: unknown, required: (name: string) => boolean, pathInput = false): MappingRow[] {
  const record = plainRecord(values);
  const known = names.map<MappingRow>((name) => ({
    name,
    required: required(name),
    pathInput,
    structured: false,
    known: true,
    mapped: Object.hasOwn(record, name),
    value: record[name],
  }));
  const extra = Object.keys(record)
    .filter((key) => !names.includes(key))
    .map<MappingRow>((key) => ({
      name: key,
      required: false,
      pathInput: false,
      structured: typeof record[key] === "object" && record[key] !== null,
      known: false,
      mapped: true,
      value: record[key],
    }));
  return [...known, ...extra];
}

/** HTTP 요청 칸. 메서드 · 경로 템플릿 · 경로 값 · 쿼리 값 · 본문 · 응답 예시다. */
function HttpRequest({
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
  const [queryName, setQueryName] = useState("");
  const params = plainRecord(binding.params);
  const method = typeof binding.method === "string" ? binding.method : "";
  const setPart = (part: "path" | "query" | "body", value: unknown) => onChange(putKey(binding, "params", putKey(params, part, value)));
  const placeholders = pathPlaceholders(binding.path);
  const pathRows = expressionRows(placeholders, params.path, () => true, true);
  // 쿼리 행은 매핑을 빼도 이름을 남길 곳이 없어 적힌 키만 보인다. 새 이름은 아래 칸으로 더한다.
  const queryRows = expressionRows(Object.keys(plainRecord(params.query)), params.query, () => false);
  const showBody = (method !== "GET" && method !== "HEAD") || params.body !== undefined;
  const addQuery = () => {
    const name = queryName.trim();
    if (!name || Object.hasOwn(plainRecord(params.query), name)) return;
    setPart("query", setParam(params.query, name, ""));
    setQueryName("");
  };

  return (
    <BindingSection title={t("procedureBooks.binding.httpRequest")} path="binding.params" issues={issues}>
      <FieldRow label={t("procedureBooks.binding.httpMethod")} path="binding.method" notes={<IssueNotes issues={issuesAt(issues, "binding.method")} />}>
        {(id, describedBy) => (
          <NativeSelect
            id={id}
            aria-describedby={describedBy}
            value={method}
            onChange={(event) => onChange(putKey(binding, "method", event.target.value || undefined))}
            className="w-32 font-mono text-xs"
          >
            {!HTTP_METHODS.some((item) => item === method) && <option value={method}>{method || "—"}</option>}
            {HTTP_METHODS.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </NativeSelect>
        )}
      </FieldRow>
      <TextField
        label={t("procedureBooks.binding.httpPath")}
        path="binding.path"
        value={binding.path}
        mono
        hint={t("procedureBooks.binding.httpPathHint")}
        onChange={(value) => onChange(putKey(binding, "path", value === "" ? undefined : value))}
        notes={<IssueNotes issues={issuesAt(issues, "binding.path")} />}
      />
      <BindingSection title={t("procedureBooks.binding.httpPathParams")} path="binding.params.path" issues={issues}>
        {pathRows.length === 0 && <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.httpPathParamsNone")}</p>}
        <ParamMappingRows
          rows={pathRows}
          basePath="binding.params.path"
          inputFields={inputFields}
          allowPrincipal
          issues={issues}
          onChange={(name, value) => setPart("path", setParam(params.path, name, value))}
        />
      </BindingSection>
      <BindingSection title={t("procedureBooks.binding.httpQuery")} path="binding.params.query" issues={issues}>
        <ParamMappingRows
          rows={queryRows}
          basePath="binding.params.query"
          inputFields={inputFields}
          allowPrincipal
          issues={issues}
          onChange={(name, value) => setPart("query", setParam(params.query, name, value))}
        />
        <div className="flex items-center gap-1.5 px-1">
          <Input
            aria-label={t("procedureBooks.binding.httpQueryName")}
            placeholder={t("procedureBooks.binding.httpQueryName")}
            value={queryName}
            onChange={(event) => setQueryName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addQuery();
              }
            }}
            className="h-8 w-48 font-mono text-xs"
          />
          <Button type="button" variant="outline" size="sm" onClick={addQuery} disabled={queryName.trim() === ""}>
            <Plus className="h-3.5 w-3.5" aria-hidden />
            {t("procedureBooks.binding.httpAddQuery")}
          </Button>
        </div>
      </BindingSection>
      {showBody && (
        <JsonField
          label={t("procedureBooks.binding.httpBody")}
          path="binding.params.body"
          value={params.body}
          hint={t("procedureBooks.binding.httpBodyHint")}
          onChange={(value) => setPart("body", value)}
          notes={<IssueNotes issues={issuesAt(issues, "binding.params.body")} />}
        />
      )}
      <JsonField
        label={t("procedureBooks.binding.responseExample")}
        path="binding.responseExample"
        value={binding.responseExample}
        required
        rows={6}
        hint={t("procedureBooks.binding.responseExampleHint")}
        onChange={(value) => onChange(putKey(binding, "responseExample", value))}
        notes={<IssueNotes issues={issuesAt(issues, "binding.responseExample")} />}
      />
    </BindingSection>
  );
}

/** 응답 경로 후보. Cafe24 는 응답 필드 목록, HTTP 는 응답 예시에서 뽑고 MakeShop 은 1단계에 없다. */
function pathCandidates(binding: Binding, operation: BindingOperation | undefined) {
  const rowsPath = typeof plainRecord(binding.rows).path === "string" ? (plainRecord(binding.rows).path as string) : "";
  if (binding.service === "http") {
    const example = binding.responseExample;
    return { output: examplePaths(example), rowsPath: exampleListPaths(example), rowItem: rowItemPaths(example, rowsPath) };
  }
  const fields = operation?.responseFields ?? [];
  return { output: [...fields], rowsPath: [...fields], rowItem: rowsFieldCandidates(fields, rowsPath) };
}

/** 출력 매핑 · 목록 매핑. 계약의 출력 · 행 필드마다 응답 경로를 적는다. */
function OutputMapping({
  tool,
  binding,
  operation,
  issues,
  onChange,
}: {
  tool: Record<string, unknown>;
  binding: Binding;
  operation: BindingOperation | undefined;
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (binding: Binding) => void;
}) {
  const t = useT();
  const candidates = pathCandidates(binding, operation);
  const output = plainRecord(binding.output);
  const outputNames = contractFieldNames(tool.output);
  const outputExtra = Object.keys(output).filter((key) => !outputNames.includes(key));
  const rows = isRecord(binding.rows) ? binding.rows : undefined;
  const rowNames = contractFieldNames(tool.rows);
  const rowFields = plainRecord(rows?.fields);
  const rowExtra = Object.keys(rowFields).filter((key) => !rowNames.includes(key));
  const showRows = rowNames.length > 0 || rows !== undefined;
  const setOutput = (name: string, value: string) => onChange(putKey(binding, "output", setParam(output, name, value === "" ? undefined : value)));
  const setRows = (next: Record<string, unknown>) => onChange(putKey(binding, "rows", next));

  return (
    <BindingSection title={t("procedureBooks.binding.output")} path="binding.output" hint={t("procedureBooks.binding.outputHint")} issues={issues}>
      {outputNames.length === 0 && outputExtra.length === 0 && !showRows && (
        <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.outputNone")}</p>
      )}
      {[...outputNames, ...outputExtra].map((name) => (
        <ResponsePathField
          key={name}
          label={<FieldName name={name} unknown={!outputNames.includes(name)} unknownLabel={t("procedureBooks.binding.unknownOutput")} />}
          path={`binding.output.${name}`}
          value={output[name]}
          candidates={candidates.output}
          issues={issues}
          onChange={(value) => setOutput(name, value)}
        />
      ))}
      {showRows && (
        <>
          <ResponsePathField
            label={t("procedureBooks.binding.rowsPath")}
            path="binding.rows.path"
            value={rows?.path}
            candidates={candidates.rowsPath}
            issues={issues}
            onChange={(value) => setRows({ ...(rows ?? {}), path: value })}
            extra={<span className="text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.rowsPathHint")}</span>}
          />
          {[...rowNames, ...rowExtra].map((name) => (
            <ResponsePathField
              key={name}
              label={
                <FieldName
                  name={t("procedureBooks.binding.rowsFieldOf", { field: name })}
                  unknown={!rowNames.includes(name)}
                  unknownLabel={t("procedureBooks.binding.unknownOutput")}
                />
              }
              path={`binding.rows.fields.${name}`}
              value={rowFields[name]}
              candidates={candidates.rowItem}
              issues={issues}
              onChange={(value) =>
                setRows({ path: typeof rows?.path === "string" ? rows.path : "", fields: setParam(rowFields, name, value === "" ? undefined : value) })
              }
            />
          ))}
        </>
      )}
    </BindingSection>
  );
}

function FieldName({ name, unknown, unknownLabel }: { name: string; unknown: boolean; unknownLabel: string }) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span className="font-mono text-[hsl(var(--foreground))]">{name}</span>
      {unknown && <Badge variant="destructive">{unknownLabel}</Badge>}
    </span>
  );
}

type OwnerMethod = "path" | "check";

/**
 * 소유자 확인. `access: owner` 계약이거나 이미 `owner` 가 적힌 바인딩에 보인다. 응답 경로는 읽기 계약만 고를 수
 * 있고(이미 적힌 경우는 그대로 보이고 승인 검증이 오류로 알린다), MakeShop 은 1단계에 쓸 수 없어 빼는 것만 된다.
 */
function OwnerCheck({
  definition,
  tool,
  binding,
  service,
  operation,
  inputFields,
  issues,
  onChange,
}: {
  definition: ProcedureBookDefinition;
  tool: Record<string, unknown>;
  binding: Binding;
  service: BindingService;
  operation: BindingOperation | undefined;
  inputFields: readonly string[];
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (binding: Binding) => void;
}) {
  const t = useT();
  const owner = isRecord(binding.owner) ? binding.owner : undefined;
  if (tool.access !== "owner" && !owner) return null;
  const selfId = typeof tool.id === "string" ? tool.id : "";
  const isRead = tool.type === "read";
  const method: OwnerMethod | "" = owner?.check !== undefined ? "check" : owner?.path !== undefined ? "path" : "";
  const makeshop = service === "makeshop";
  const methods: OwnerMethod[] = makeshop ? [] : isRead ? ["path", "check"] : ["check"];
  if (method && !methods.includes(method)) methods.unshift(method);
  const candidates = pathCandidates(binding, operation);
  const rowsPresent = isRecord(binding.rows);
  const checkTool = typeof owner?.check === "string" ? collectionItems(definition, "tools").find((item) => item.id === owner.check) : undefined;
  const checkInputs = contractFieldNames(checkTool?.input);
  const checkRequired = (name: string) => {
    const field = isRecord(checkTool?.input) ? checkTool.input[name] : undefined;
    return !(isRecord(field) && field.optional === true);
  };

  const pick = (next: string) => {
    if (next === "path") onChange(putKey(binding, "owner", { path: typeof owner?.path === "string" ? owner.path : "" }));
    else if (next === "check") onChange(putKey(binding, "owner", { check: "" }));
    else onChange(putKey(binding, "owner", undefined));
  };

  return (
    <BindingSection
      title={t("procedureBooks.binding.owner")}
      path="binding.owner"
      hint={makeshop ? t("procedureBooks.binding.ownerMakeshop") : isRead ? undefined : t("procedureBooks.binding.ownerWriteHint")}
      issues={issues}
    >
      <FieldRow label={t("procedureBooks.binding.ownerMethod")} path="binding.owner.method">
        {(id, describedBy) => (
          <NativeSelect
            id={id}
            aria-describedby={describedBy}
            value={method}
            onChange={(event) => pick(event.target.value)}
            className="w-48 text-xs"
          >
            <option value="">{t("procedureBooks.binding.none")}</option>
            {methods.map((item) => (
              <option key={item} value={item}>
                {item === "path" ? t("procedureBooks.binding.ownerByPath") : t("procedureBooks.binding.ownerByCheck")}
              </option>
            ))}
          </NativeSelect>
        )}
      </FieldRow>
      {method === "path" && (
        <ResponsePathField
          label={t("procedureBooks.binding.ownerPath")}
          path="binding.owner.path"
          value={owner?.path}
          candidates={rowsPresent ? candidates.rowItem : candidates.output}
          issues={issues}
          onChange={(value) => onChange(putKey(binding, "owner", { ...owner, path: value }))}
        />
      )}
      {method === "check" && (
        <>
          <IdSelectField
            label={t("procedureBooks.binding.ownerCheck")}
            path="binding.owner.check"
            value={owner?.check}
            options={ownerCheckToolOptions(definition, selfId)}
            allowEmpty
            notes={<IssueNotes issues={issuesAt(issues, "binding.owner.check")} />}
            onChange={(next) => {
              const target = collectionItems(definition, "tools").find((item) => item.id === next);
              onChange(
                putKey(binding, "owner", {
                  check: next ?? "",
                  params: ownerCheckParams(owner?.params, contractFieldNames(target?.input), inputFields),
                }),
              );
            }}
          />
          {checkTool && checkInputs.length === 0 && (
            <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.binding.ownerCheckNoInputs")}</p>
          )}
          <BindingSection title={t("procedureBooks.binding.params")} path="binding.owner.params" issues={issues}>
            <ParamMappingRows
              rows={expressionRows(checkInputs, owner?.params, checkRequired)}
              basePath="binding.owner.params"
              inputFields={inputFields}
              allowPrincipal={false}
              allowLiteral={false}
              issues={issues}
              onChange={(name, value) => onChange(putKey(binding, "owner", { ...owner, params: setParam(owner?.params, name, value) }))}
            />
          </BindingSection>
        </>
      )}
    </BindingSection>
  );
}
