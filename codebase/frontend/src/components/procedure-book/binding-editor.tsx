"use client";

import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { useLocale, useT } from "@/lib/i18n";
import { readCafe24Extras, resolveCafe24OperationLabel } from "@/lib/node-definitions/cafe24-extras";
import { readMakeshopExtras, resolveMakeshopOperationLabel } from "@/lib/node-definitions/makeshop-extras";
import { useNodeDefinitionsStore } from "@/lib/node-definitions";
import { isRecord } from "./definition-model";
import {
  BINDING_SERVICES,
  REQUEST_FORMS,
  contractFieldNames,
  filterOperationGroups,
  findOperation,
  issuesAt,
  mappingRows,
  operationGroups,
  putKey,
  serviceChoices,
  serviceIssues,
  setParam,
  switchOperation,
  switchService,
  type Binding,
  type BindingOperation,
  type BindingService,
  type OperationGroup,
} from "./binding-model";
import { BindingSection, IssueNotes, ParamMappingRows } from "./binding-fields";
import { EmailRequest } from "./binding-email";
import { HttpRequest } from "./binding-http";
import { OutputMapping } from "./binding-output";
import { OwnerCheck } from "./binding-owner";
import { McpRequest } from "./binding-mcp";
import { WorkflowRequest } from "./binding-workflow";
import { WebhookRequest } from "./binding-webhook";
import { FieldRow } from "./form-fields";
import { useFieldLabels } from "./editor-parts";

/**
 * 도구 계약의 바인딩 편집기(CLE-SOP-BOOK-UI 「바인딩 편집기」, 형식은 CLE-SOP-BOOK-SCHEMA 「바인딩」).
 *
 * 서비스 유형을 고르고 Cafe24 · MakeShop 은 operation 과 입력 매핑을, HTTP · 이메일 · 웹훅 · MCP 는 저마다의 요청 칸을
 * 채운다. 출력 매핑 · 목록 매핑 · 소유자 확인은 모두 같다. 바인딩이 맞는지는 서버 승인 검증(「바인딩 검사」)이
 * 판정하고 그 항목을 해당 칸 아래에 보인다. 화면에는 규칙을 따로 두지 않고 고를 수 없는 것(MakeShop 의 고객 ID ·
 * 소유자 확인, 쓰기 계약의 응답 경로 소유자 확인, 읽기 계약의 이메일 · 웹훅, 받는 주소의 고객 ID)만 후보에서 뺀다.
 */
export function BindingEditor({
  tools,
  tool,
  issues,
  onChange,
}: {
  /** 정의의 계약 목록. 소유자 확인의 사전 조회 계약을 여기서 고른다. */
  tools: readonly Record<string, unknown>[];
  tool: Record<string, unknown>;
  /** 이 계약의 승인 검증 항목. */
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (binding: Binding | undefined) => void;
}) {
  const t = useT();
  const { label } = useFieldLabels();
  const binding = isRecord(tool.binding) ? tool.binding : undefined;
  const service = BINDING_SERVICES.find((item) => item === binding?.service);
  const requestForm = service && REQUEST_FORMS[service];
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
            {serviceChoices(tool.type, service).map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </NativeSelect>
        )}
      </FieldRow>
      {binding && service && requestForm === "operation" && (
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
      {binding && requestForm === "http" && <HttpRequest binding={binding} inputFields={inputFields} issues={issues} onChange={onChange} />}
      {binding && requestForm === "email" && <EmailRequest binding={binding} inputFields={inputFields} issues={issues} onChange={onChange} />}
      {binding && requestForm === "webhook" && <WebhookRequest binding={binding} issues={issues} onChange={onChange} />}
      {binding && requestForm === "mcp" && (
        <McpRequest binding={binding} isRead={tool.type === "read"} inputFields={inputFields} issues={issues} onChange={onChange} />
      )}
      {binding && requestForm === "workflow" && (
        <WorkflowRequest binding={binding} isRead={tool.type === "read"} inputFields={inputFields} issues={issues} onChange={onChange} />
      )}
      {binding && service && (
        <>
          <OutputMapping tool={tool} binding={binding} operation={operation} issues={issues} onChange={onChange} />
          <OwnerCheck
            tools={tools}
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
    // 실패는 스토어가 status 로 남기고 아래 status 가 그 안내를 보인다. 다시 던진 거절은 여기서 받아 둔다.
    if (needsCatalog) load().catch(() => undefined);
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
