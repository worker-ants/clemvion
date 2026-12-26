"use client";

import type { ReactNode } from "react";
import { AlertCircle, AlertTriangle, ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils/cn";
import { useT } from "@/lib/i18n";
import { translateProcedureBookCheckIssue } from "@/lib/i18n/procedure-book-check-labels";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type {
  ProcedureBookCheckIssue,
  ProcedureBookCheckKind,
} from "@/lib/api/procedure-books";
import {
  GUIDE_EMBEDDING_MAX_CHARS,
  definitionAnchorId,
  edgeTargetId,
  extendsChain,
  guideEmbeddingLength,
  isRecord,
  type IssueIndex,
  type ReadDefinition,
} from "./definition-model";

/**
 * 절차 · 개념 체계 · 도구 · 안내 문서 탭의 읽기 전용 보기(CLE-SOP-BOOK-UI 「상세」).
 *
 * 뷰어와 버전 이력이 이 보기를 쓰고 편집자는 같은 자리에 편집 폼(`definition-editors.tsx`)을 본다.
 * 승인 검증 항목을 눌렀을 때 옮겨 갈 위치를 주려고 항목마다 `definitionAnchorId` 를, 필드마다
 * `data-field-path`(대상 안 경로)를 단다.
 */

type FieldKey =
  | "id"
  | "label"
  | "semanticCondition"
  | "condition"
  | "unavailable"
  | "needs"
  | "automation"
  | "escalateTo"
  | "action"
  | "outputs"
  | "failure"
  | "terminal"
  | "guides"
  | "parent"
  | "anchorable"
  | "identifier"
  | "owner"
  | "verifyTool"
  | "properties"
  | "classId"
  | "description"
  | "traversable"
  | "direction"
  | "from"
  | "to"
  | "name"
  | "type"
  | "access"
  | "requiredRoles"
  | "input"
  | "output"
  | "rows"
  | "returns"
  | "source"
  | "binding"
  | "title"
  | "body"
  | "acl";

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isRecord(value)) return Object.keys(value).length === 0;
  return false;
}

export function JsonBlock({ value }: { value: unknown }) {
  return (
    <pre className="max-h-64 overflow-auto rounded bg-[hsl(var(--muted))] px-2 py-1.5 font-mono text-[11px] leading-relaxed">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

function Value({ value }: { value: unknown }) {
  const t = useT();
  if (typeof value === "boolean") {
    return <span>{value ? t("procedureBooks.definition.yes") : t("procedureBooks.definition.no")}</span>;
  }
  if (typeof value === "string" || typeof value === "number") {
    return <span className="whitespace-pre-wrap break-words">{String(value)}</span>;
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return (
      <span className="flex flex-wrap gap-1">
        {(value as string[]).map((item) => (
          <code key={item} className="rounded bg-[hsl(var(--muted))] px-1.5 py-0.5 text-[11px]">
            {item}
          </code>
        ))}
      </span>
    );
  }
  return <JsonBlock value={value} />;
}

/** 필드 한 줄. 값이 비어 있으면 그리지 않는다. `path` 는 대상 안 경로(`action.toolId`)다. */
function Field({
  field,
  value,
  path = field,
  children,
}: {
  field: FieldKey;
  value?: unknown;
  path?: string;
  children?: ReactNode;
}) {
  const t = useT();
  if (children === undefined && isEmptyValue(value)) return null;
  return (
    <div
      data-field-path={path}
      tabIndex={-1}
      className="grid grid-cols-[10rem_1fr] gap-3 rounded px-1 py-1 text-sm outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
    >
      <dt className="text-xs text-[hsl(var(--muted-foreground))]">
        {t(`procedureBooks.definition.fields.${field}`)}
      </dt>
      <dd className="min-w-0">{children ?? <Value value={value} />}</dd>
    </div>
  );
}

function IssueMarker({ issues }: { issues: ProcedureBookCheckIssue[] | undefined }) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  if (!issues || issues.length === 0) return null;
  const errors = issues.filter((issue) => issue.severity === "error").length;
  const warnings = issues.length - errors;
  const Icon = errors > 0 ? AlertCircle : AlertTriangle;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-xs",
        errors > 0 ? "text-[hsl(var(--destructive))]" : "text-amber-600 dark:text-amber-400",
      )}
      title={issues.map((issue) => translateProcedureBookCheckIssue(issue, locale)).join("\n")}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {t("procedureBooks.definition.issueCount", { errors, warnings })}
    </span>
  );
}

/** 정의 항목 하나. 검증 항목을 눌렀을 때 초점을 받는다. 편집 폼도 같은 카드를 쓴다. */
export function ItemCard({
  kind,
  target,
  issues,
  header,
  children,
}: {
  kind: ProcedureBookCheckKind;
  target: string;
  issues: IssueIndex;
  header: ReactNode;
  children?: ReactNode;
}) {
  const anchor = definitionAnchorId(kind, target);
  return (
    <section
      id={anchor}
      tabIndex={-1}
      className="scroll-mt-24 rounded-lg border border-[hsl(var(--border))] p-4 outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
    >
      <header className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">{header}</div>
        <IssueMarker issues={issues.get(anchor)} />
      </header>
      {children && <dl className="space-y-0.5">{children}</dl>}
    </section>
  );
}

export function Id({ children }: { children: string }) {
  return <code className="rounded bg-[hsl(var(--muted))] px-1.5 py-0.5 font-mono text-xs">{children}</code>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-8 text-center text-sm text-[hsl(var(--muted-foreground))]">{children}</p>;
}

// ── 절차 ──

/** 허용 값과 값 이름. 이름이 있으면 `A = 고객 변심` 으로 쓴다. 글자 값은 허용 값이 없어 이름을 붙인 값만 쓴다. */
function valuesText(type: Record<string, unknown>): string {
  const labels = isRecord(type.labels) ? type.labels : {};
  const values = Array.isArray(type.values) ? type.values.map(String) : Object.keys(labels);
  if (values.length === 0) return "";
  return ` (${values.map((value) => (typeof labels[value] === "string" ? `${value} = ${labels[value]}` : value)).join(", ")})`;
}

function NeedsTable({ needs }: { needs: Record<string, unknown> }) {
  const t = useT();
  const rows = Object.entries(needs);
  return (
    <table className="w-full text-xs">
      <thead>
        <tr className="text-left text-[hsl(var(--muted-foreground))]">
          <th className="py-1 pr-2 font-normal">{t("procedureBooks.definition.needs.name")}</th>
          <th className="py-1 pr-2 font-normal">{t("procedureBooks.definition.needs.kind")}</th>
          <th className="py-1 pr-2 font-normal">{t("procedureBooks.definition.needs.required")}</th>
          <th className="py-1 pr-2 font-normal">{t("procedureBooks.definition.needs.grounding")}</th>
          <th className="py-1 font-normal">{t("procedureBooks.definition.needs.acquire")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, raw]) => {
          const need = isRecord(raw) ? raw : {};
          const type = isRecord(need.type) ? need.type : {};
          return (
            <tr
              key={name}
              data-field-path={`needs.${name}`}
              tabIndex={-1}
              className="border-t border-[hsl(var(--border))] align-top outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
            >
              <td className="py-1 pr-2 font-mono">{name}</td>
              <td className="py-1 pr-2 font-mono">
                {typeof type.kind === "string" ? type.kind : "—"}
                {valuesText(type)}
              </td>
              <td className="py-1 pr-2">
                {need.required === false
                  ? t("procedureBooks.definition.no")
                  : t("procedureBooks.definition.yes")}
              </td>
              <td className="py-1 pr-2 font-mono">
                {typeof need.grounding === "string" ? need.grounding : "—"}
              </td>
              <td className="py-1 font-mono">
                {Array.isArray(need.acquire)
                  ? need.acquire
                      .map((step) => (typeof step === "string" ? step : JSON.stringify(step)))
                      .join(" → ")
                  : "—"}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * 절차 항목 하나의 읽기 전용 칸(상속 사슬 · 다음 절차 제외). 「절차」 탭 카드와 그래프 옆 패널이 같이 쓴다.
 * `<dl>` 안에 둔다.
 */
export function ProcedureFieldList({ procedure }: { procedure: Record<string, unknown> }) {
  return (
    <>
      <Field field="semanticCondition" value={procedure.semanticCondition} />
      <Field field="condition" value={procedure.condition} />
      <Field field="unavailable" value={procedure.unavailable} />
      {isRecord(procedure.needs) && !isEmptyValue(procedure.needs) && (
        <Field field="needs">
          <NeedsTable needs={procedure.needs} />
        </Field>
      )}
      <Field field="escalateTo" value={procedure.escalateTo} />
      <Field field="action" value={procedure.action} />
      <Field field="outputs" value={procedure.outputs} />
      <Field field="failure" value={procedure.failure} />
      <Field field="terminal" value={procedure.terminal} />
      <Field field="guides" value={procedure.guides} />
    </>
  );
}

export function ProceduresView({
  definition,
  issues,
}: {
  definition: ReadDefinition;
  issues: IssueIndex;
}) {
  const t = useT();
  if (definition.procedures.length === 0) {
    return <Empty>{t("procedureBooks.definition.empty.procedures")}</Empty>;
  }
  return (
    <div className="space-y-3">
      {definition.procedures.map((procedure) => {
        const chain = extendsChain(definition.procedures, procedure.id);
        const next = Array.isArray(procedure.next) ? (procedure.next as string[]) : [];
        return (
          <ItemCard
            key={procedure.id}
            kind="procedure"
            target={procedure.id}
            issues={issues}
            header={
              <>
                <Id>{procedure.id}</Id>
                {typeof procedure.label === "string" && (
                  <span className="font-medium">{procedure.label}</span>
                )}
                {procedure.entry === true && (
                  <Badge variant="outline">{t("procedureBooks.definition.entry")}</Badge>
                )}
                {typeof procedure.automation === "string" && (
                  <Badge variant="outline" className="font-mono">
                    {procedure.automation}
                  </Badge>
                )}
              </>
            }
          >
            {chain.length > 1 && (
              <div
                data-field-path="extends"
                tabIndex={-1}
                className="flex flex-wrap items-center gap-1 rounded px-1 py-1 text-xs outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
              >
                <span className="mr-1 text-[hsl(var(--muted-foreground))]">
                  {t("procedureBooks.definition.extendsChain")}
                </span>
                {chain.map((id, index) => (
                  <span key={id} className="inline-flex items-center gap-1">
                    {index > 0 && <ArrowRight className="h-3 w-3" aria-hidden="true" />}
                    <code className="font-mono">{id}</code>
                  </span>
                ))}
              </div>
            )}
            {next.length > 0 && (
              <div
                data-field-path="next"
                tabIndex={-1}
                className="flex flex-wrap items-center gap-1 rounded px-1 py-1 text-xs outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]"
              >
                <span className="mr-1 text-[hsl(var(--muted-foreground))]">
                  {t("procedureBooks.definition.next")}
                </span>
                {next.map((id) => (
                  <a
                    key={id}
                    href={`#${definitionAnchorId("procedure", id)}`}
                    className="rounded bg-[hsl(var(--muted))] px-1.5 py-0.5 font-mono hover:underline"
                  >
                    {id}
                  </a>
                ))}
              </div>
            )}
            <ProcedureFieldList procedure={procedure} />
          </ItemCard>
        );
      })}
    </div>
  );
}

// ── 개념 체계 ──

function OntologySection({ title, children, count }: { title: string; children: ReactNode; count: number }) {
  const t = useT();
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">
        {title} <span className="text-[hsl(var(--muted-foreground))]">{count}</span>
      </h3>
      {count === 0 ? (
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          {t("procedureBooks.definition.empty.section")}
        </p>
      ) : (
        <div className="space-y-2">{children}</div>
      )}
    </div>
  );
}

/** 클래스 하나의 읽기 전용 칸. `<dl>` 안에 둔다. */
export function ClassFieldList({ item }: { item: Record<string, unknown> }) {
  return (
    <>
      <Field field="parent" value={item.parent} />
      <Field field="anchorable" value={item.anchorable} />
      <Field field="identifier" value={item.identifier} />
      <Field field="owner" value={item.owner} />
      <Field field="verifyTool" value={item.verifyTool} />
      <Field field="properties" value={item.properties} />
    </>
  );
}

/** 인스턴스 하나의 읽기 전용 칸. `<dl>` 안에 둔다. */
export function InstanceFieldList({ item }: { item: Record<string, unknown> }) {
  return (
    <>
      <Field field="classId" value={item.classId} />
      <Field field="description" value={item.description} />
      <Field field="guides" value={item.guides} />
    </>
  );
}

export function OntologyView({
  definition,
  issues,
}: {
  definition: ReadDefinition;
  issues: IssueIndex;
}) {
  const t = useT();
  return (
    <div className="space-y-6">
      <OntologySection title={t("procedureBooks.definition.ontology.classes")} count={definition.classes.length}>
        {definition.classes.map((item) => (
          <ItemCard
            key={item.id}
            kind="class"
            target={item.id}
            issues={issues}
            header={
              <>
                <Id>{item.id}</Id>
                {typeof item.label === "string" && <span className="font-medium">{item.label}</span>}
              </>
            }
          >
            <ClassFieldList item={item} />
          </ItemCard>
        ))}
      </OntologySection>
      <OntologySection title={t("procedureBooks.definition.ontology.instances")} count={definition.instances.length}>
        {definition.instances.map((item) => (
          <ItemCard
            key={item.id}
            kind="instance"
            target={item.id}
            issues={issues}
            header={
              <>
                <Id>{item.id}</Id>
                {typeof item.label === "string" && <span className="font-medium">{item.label}</span>}
              </>
            }
          >
            <InstanceFieldList item={item} />
          </ItemCard>
        ))}
      </OntologySection>
      <OntologySection title={t("procedureBooks.definition.ontology.relations")} count={definition.relations.length}>
        {definition.relations.map((item) => (
          <ItemCard
            key={item.name}
            kind="relation"
            target={item.name}
            issues={issues}
            header={<Id>{item.name}</Id>}
          >
            <Field field="traversable" value={item.traversable} />
            <Field field="direction" value={item.direction} />
            <Field field="description" value={item.description} />
          </ItemCard>
        ))}
      </OntologySection>
      <OntologySection title={t("procedureBooks.definition.ontology.edges")} count={definition.edges.length}>
        {definition.edges.map((item) => {
          const id = edgeTargetId(item);
          return (
            <ItemCard
              key={id}
              kind="edge"
              target={id}
              issues={issues}
              header={
                <span className="inline-flex items-center gap-1.5 text-sm">
                  <Id>{item.from}</Id>
                  <span className="font-mono text-xs text-[hsl(var(--muted-foreground))]">{item.name}</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  <Id>{item.to}</Id>
                </span>
              }
            />
          );
        })}
      </OntologySection>
    </div>
  );
}

// ── 도구 ──

export function ToolsView({
  definition,
  issues,
}: {
  definition: ReadDefinition;
  issues: IssueIndex;
}) {
  const t = useT();
  if (definition.tools.length === 0) {
    return <Empty>{t("procedureBooks.definition.empty.tools")}</Empty>;
  }
  return (
    <div className="space-y-3">
      {definition.tools.map((tool) => (
        <ItemCard
          key={tool.id}
          kind="tool"
          target={tool.id}
          issues={issues}
          header={
            <>
              <Id>{tool.id}</Id>
              {typeof tool.type === "string" && (
                <Badge variant="outline" className="font-mono">
                  {tool.type}
                </Badge>
              )}
              {isRecord(tool.binding) && typeof tool.binding.service === "string" && (
                <Badge variant="outline" className="font-mono">
                  {tool.binding.service}
                </Badge>
              )}
            </>
          }
        >
          <Field field="description" value={tool.description} />
          <Field field="access" value={tool.access} />
          <Field field="owner" value={tool.owner} />
          <Field field="requiredRoles" value={tool.requiredRoles} />
          <Field field="input" value={tool.input} />
          <Field field="output" value={tool.output} />
          <Field field="rows" value={tool.rows} />
          <Field field="returns" value={tool.returns} />
          <Field
            field="source"
            value={
              tool.source === "knowledge_base" ? t("procedureBooks.definition.sources.knowledgeBase") : tool.source
            }
          />
          <Field field="binding" value={tool.binding} />
        </ItemCard>
      ))}
    </div>
  );
}

// ── 안내 문서 ──

export function GuidesView({
  definition,
  issues,
}: {
  definition: ReadDefinition;
  issues: IssueIndex;
}) {
  const t = useT();
  if (definition.guides.length === 0) {
    return <Empty>{t("procedureBooks.definition.empty.guides")}</Empty>;
  }
  return (
    <div className="space-y-3">
      {definition.guides.map((guide) => {
        const title = typeof guide.title === "string" ? guide.title : "";
        const body = typeof guide.body === "string" ? guide.body : "";
        const length = guideEmbeddingLength(title, body);
        const tooLong = length > GUIDE_EMBEDDING_MAX_CHARS;
        const roles = isRecord(guide.acl) && Array.isArray(guide.acl.roles) ? guide.acl.roles : [];
        return (
          <ItemCard
            key={guide.id}
            kind="guide"
            target={guide.id}
            issues={issues}
            header={
              <>
                <Id>{guide.id}</Id>
                <span className="font-medium">{title}</span>
              </>
            }
          >
            <Field field="body" value={body} />
            <Field field="acl" path="acl.roles">
              {roles.length > 0 ? (
                <Value value={roles} />
              ) : (
                <span className="text-xs">{t("procedureBooks.definition.allRoles")}</span>
              )}
            </Field>
            <p
              className={cn(
                "px-1 pt-1 text-xs",
                tooLong ? "text-[hsl(var(--destructive))]" : "text-[hsl(var(--muted-foreground))]",
              )}
              data-testid={`guide-length-${guide.id}`}
            >
              {t("procedureBooks.definition.guideLength", {
                count: length,
                max: GUIDE_EMBEDDING_MAX_CHARS,
              })}
              {tooLong && ` · ${t("procedureBooks.definition.guideTooLong")}`}
            </p>
          </ItemCard>
        );
      })}
    </div>
  );
}
