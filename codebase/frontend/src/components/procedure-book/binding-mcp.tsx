"use client";

import { useId, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { integrationListQuery } from "@/components/editor/settings-panel/node-configs/integration-selector";
import { integrationsApi, type McpListedTool, type McpToolListResponse } from "@/lib/api/integrations";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { serverErrorMessage, type ServerErrorKeyTable } from "@/lib/api/server-error-messages";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";
import { AddNameField, BindingSection, IssueNotes, ParamMappingRows } from "./binding-fields";
import { issuesAt, putKey, setParam, type Binding } from "./binding-model";
import { JsonField, TextField } from "./form-fields";
import { filterMcpTools, mcpArgumentRows, pickMcpTool } from "./mcp-arguments";

const MCP_SERVICE = ["mcp"];

/** 도구 목록 조회의 에러 코드마다 보일 글(CLE-INT-MCP-CONN 「도구 목록 조회」). 502 의 서버 문구는 일반 문구라 코드로 고른다. */
export const MCP_TOOL_LIST_ERRORS: ServerErrorKeyTable = {
  RESOURCE_NOT_FOUND: "procedureBooks.binding.mcpErrorNotFound",
  INTEGRATION_TYPE_MISMATCH: "procedureBooks.binding.mcpErrorNotMcp",
  INTEGRATION_NOT_CONNECTED: "procedureBooks.binding.mcpErrorNotConnected",
  INTEGRATION_CREDENTIALS_UNREADABLE: "procedureBooks.binding.mcpErrorCredentials",
  MCP_HTTPS_REQUIRED: "procedureBooks.binding.mcpErrorUrl",
  MCP_HOST_BLOCKED: "procedureBooks.binding.mcpErrorUrl",
  MCP_AUTH_FAILED: "procedureBooks.binding.mcpErrorAuth",
  MCP_CONNECT_FAILED: "procedureBooks.binding.mcpErrorConnect",
  MCP_LIST_FAILED: "procedureBooks.binding.mcpErrorList",
  MCP_TIMEOUT: "procedureBooks.binding.mcpErrorTimeout",
  MCP_READ_LIMIT_EXCEEDED: "procedureBooks.binding.mcpErrorTooLarge",
};

const mutedText = "text-xs text-[hsl(var(--muted-foreground))]";
const errorText = "text-xs text-[hsl(var(--destructive))]";

/**
 * MCP 칸. 서버에서 도구를 골라 도구 이름과 입력 규격 사본을 채우거나 손으로 적고, 규격의 인자마다 값을 고른다. 부를 서버는
 * 노드의 연결 칸이 정하므로 절차집에는 어느 통합에서 가져왔는지 남기지 않는다.
 */
export function McpRequest({
  binding,
  isRead,
  inputFields,
  issues,
  onChange,
}: {
  binding: Binding;
  isRead: boolean;
  inputFields: readonly string[];
  issues: readonly ProcedureBookCheckIssue[] | undefined;
  onChange: (binding: Binding) => void;
}) {
  const t = useT();
  const rows = mcpArgumentRows(binding.inputSchema, binding.params);
  const setArgument = (name: string, value: unknown) => onChange(putKey(binding, "params", setParam(binding.params, name, value)));

  return (
    <BindingSection title={t("procedureBooks.binding.mcpRequest")}>
      <McpToolSource selected={binding.operation} onPick={(tool) => onChange(pickMcpTool(binding, tool))} />
      <TextField
        label={t("procedureBooks.binding.mcpTool")}
        path="binding.operation"
        value={binding.operation}
        mono
        hint={isRead ? t("procedureBooks.binding.mcpReadHint") : undefined}
        onChange={(value) => onChange(putKey(binding, "operation", value === "" ? undefined : value))}
        notes={<IssueNotes issues={issuesAt(issues, "binding.operation")} />}
      />
      <JsonField
        label={t("procedureBooks.binding.mcpInputSchema")}
        path="binding.inputSchema"
        value={binding.inputSchema}
        rows={6}
        hint={t("procedureBooks.binding.mcpInputSchemaHint")}
        // 빈 객체도 규격이라 `putKey` 로 지우지 않는다.
        onChange={(value) => onChange(value === undefined ? putKey(binding, "inputSchema", undefined) : { ...binding, inputSchema: value })}
        notes={<IssueNotes issues={issuesAt(issues, "binding.inputSchema")} />}
      />
      <BindingSection title={t("procedureBooks.binding.mcpArguments")} path="binding.params" issues={issues}>
        {rows.length === 0 && <p className={cn("px-1", mutedText)}>{t("procedureBooks.binding.mcpArgumentsNone")}</p>}
        <ParamMappingRows
          rows={rows}
          basePath="binding.params"
          inputFields={inputFields}
          allowPrincipal
          unknownLabel={t("procedureBooks.binding.mcpUnknownArgument")}
          issues={issues}
          onChange={setArgument}
        />
        <AddNameField
          label={t("procedureBooks.binding.mcpArgumentName")}
          buttonLabel={t("procedureBooks.binding.mcpAddArgument")}
          taken={rows.map((row) => row.name)}
          onAdd={(name) => setArgument(name, "")}
        />
      </BindingSection>
      <JsonField
        label={t("procedureBooks.binding.responseExample")}
        path="binding.responseExample"
        value={binding.responseExample}
        rows={6}
        hint={t("procedureBooks.binding.mcpResponseExampleHint")}
        onChange={(value) => onChange(putKey(binding, "responseExample", value))}
        notes={<IssueNotes issues={issuesAt(issues, "binding.responseExample")} />}
      />
    </BindingSection>
  );
}

/** 「서버에서 가져오기」. 고른 통합의 도구 목록을 읽어 하나를 고르게 한다. 통합과 목록은 화면에만 두고 저장하지 않는다. */
function McpToolSource({ selected, onPick }: { selected: unknown; onPick: (tool: McpListedTool) => void }) {
  const t = useT();
  const selectId = useId();
  const [integrationId, setIntegrationId] = useState("");
  const { data, isLoading, isError } = useQuery(integrationListQuery(MCP_SERVICE));
  const integrations = data?.data ?? [];
  const usable = integrations.some((item) => item.status === "connected");
  // 통합을 바꾸면 `reset` 으로 앞 요청과 떼어 놓아서 늦게 온 답이 새로 고른 통합의 목록으로 보이지 않는다.
  const { data: list, error, isPending, mutate, reset } = useMutation({ mutationFn: (id: string) => integrationsApi.mcpTools(id) });

  return (
    <BindingSection title={t("procedureBooks.binding.mcpFetchTitle")} hint={t("procedureBooks.binding.mcpFetchHint")}>
      <div className="flex flex-wrap items-center gap-1.5 px-1">
        <label htmlFor={selectId} className={mutedText}>
          {t("procedureBooks.binding.mcpIntegration")}
        </label>
        <NativeSelect
          id={selectId}
          value={integrationId}
          disabled={!usable}
          onChange={(event) => {
            setIntegrationId(event.target.value);
            reset();
          }}
          className="w-64 text-xs"
        >
          <option value="">{t("procedureBooks.binding.none")}</option>
          {integrations.map((item) => (
            <option key={item.id} value={item.id} disabled={item.status !== "connected"}>
              {item.status === "connected" ? item.name : t("procedureBooks.binding.mcpIntegrationNotConnected", { name: item.name })}
            </option>
          ))}
        </NativeSelect>
        <Button type="button" variant="outline" size="sm" disabled={integrationId === "" || isPending} onClick={() => mutate(integrationId)}>
          {isPending ? t("procedureBooks.binding.mcpFetching") : t("procedureBooks.binding.mcpFetch")}
        </Button>
      </div>
      {isError && (
        <p role="alert" className={cn("px-1", errorText)}>
          {t("procedureBooks.binding.mcpIntegrationsFailed")}
        </p>
      )}
      {!isLoading && !isError && !usable && <p className={cn("px-1", mutedText)}>{t("procedureBooks.binding.mcpNoIntegration")}</p>}
      {error && (
        <p role="alert" className={cn("px-1", errorText)}>
          {serverErrorMessage(error, t, t("procedureBooks.binding.mcpFetchFailed"), MCP_TOOL_LIST_ERRORS)}
        </p>
      )}
      {list && <McpToolList list={list} selected={selected} onPick={onPick} />}
    </BindingSection>
  );
}

/** 가져온 도구 목록. 서버가 알린 표시 이름과 설명은 여기에만 보인다. */
function McpToolList({ list, selected, onPick }: { list: McpToolListResponse; selected: unknown; onPick: (tool: McpListedTool) => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  if (list.items.length === 0) {
    return (
      <p role="status" className={cn("px-1", mutedText)}>
        {t("procedureBooks.binding.mcpToolsEmpty")}
      </p>
    );
  }
  const visible = filterMcpTools(list.items, query);
  return (
    <div className="space-y-1 px-1">
      <Input
        type="search"
        aria-label={t("procedureBooks.binding.mcpToolSearch")}
        placeholder={t("procedureBooks.binding.mcpToolSearch")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        className="h-8 w-64 text-xs"
      />
      {list.truncated && (
        <p role="status" className="text-xs text-amber-600 dark:text-amber-400">
          {t("procedureBooks.binding.mcpToolsTruncated", { count: list.items.length })}
        </p>
      )}
      {visible.length === 0 && <p className={mutedText}>{t("procedureBooks.binding.mcpToolNoMatch")}</p>}
      {visible.length > 0 && (
        <ul className="max-h-64 divide-y divide-[hsl(var(--border))] overflow-y-auto rounded-md border border-[hsl(var(--border))]">
          {visible.map((tool) => (
            <li key={tool.name}>
              <button
                type="button"
                aria-pressed={tool.name === selected}
                onClick={() => onPick(tool)}
                className={cn(
                  "w-full space-y-0.5 px-2 py-1.5 text-left text-xs hover:bg-[hsl(var(--accent))] focus:outline-none focus:ring-1 focus:ring-inset focus:ring-[hsl(var(--ring))]",
                  tool.name === selected && "bg-[hsl(var(--accent))]",
                )}
              >
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="break-all font-mono">{tool.name}</span>
                  {tool.title && <span>{tool.title}</span>}
                </span>
                {tool.description && <span className={cn("line-clamp-2 break-words", mutedText)}>{tool.description}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
