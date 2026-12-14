"use client";

import { NativeSelect } from "@/components/ui/native-select";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { useT } from "@/lib/i18n";
import { isRecord } from "./definition-model";
import {
  contractFieldNames,
  expressionRows,
  issuesAt,
  ownerCheckParams,
  ownerMethods,
  pathCandidates,
  pickOwnerMethod,
  putKey,
  setParam,
  type Binding,
  type BindingOperation,
  type BindingService,
  type OwnerMethod,
} from "./binding-model";
import { BindingSection, IssueNotes, ParamMappingRows, ResponsePathField } from "./binding-fields";
import { FieldRow, IdSelectField } from "./form-fields";
import { ownerCheckToolOptions } from "./id-candidates";

/** 소유자 확인이 계약에서 읽는 키. `editor-candidates` 가 이 키만 남겨 넘기므로 아래 코드가 다른 키를 읽으면 여기에 더한다. */
export const OWNER_CHECK_KEYS = ["id", "type", "returns", "input"] as const;

/**
 * 소유자 확인. `access: owner` 계약이거나 이미 `owner` 가 적힌 바인딩에 보인다. 응답 경로는 읽기 계약만 고를 수
 * 있고(이미 적힌 경우는 그대로 보이고 승인 검증이 오류로 알린다), MakeShop 은 1단계에 쓸 수 없어 빼는 것만 된다.
 */
export function OwnerCheck({
  tools,
  tool,
  binding,
  service,
  operation,
  inputFields,
  issues,
  onChange,
}: {
  /** 정의의 계약 목록. 사전 조회 계약 후보와 그 입력을 여기서 찾는다. */
  tools: readonly Record<string, unknown>[];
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
  const methods = ownerMethods(service, isRead, method);
  const candidates = pathCandidates(binding, operation);
  const rowsPresent = isRecord(binding.rows);
  const checkTool = typeof owner?.check === "string" ? tools.find((item) => item.id === owner.check) : undefined;
  const checkInputs = contractFieldNames(checkTool?.input);
  const checkRequired = (name: string) => {
    const field = isRecord(checkTool?.input) ? checkTool.input[name] : undefined;
    return !(isRecord(field) && field.optional === true);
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
            onChange={(event) => onChange(pickOwnerMethod(binding, event.target.value))}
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
            options={ownerCheckToolOptions({ tools }, selfId)}
            allowEmpty
            notes={<IssueNotes issues={issuesAt(issues, "binding.owner.check")} />}
            onChange={(next) => {
              const target = tools.find((item) => item.id === next);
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
