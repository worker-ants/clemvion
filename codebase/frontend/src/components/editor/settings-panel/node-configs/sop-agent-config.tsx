"use client";

import { useId, useMemo } from "react";
import Link from "next/link";
import {
  useQueries,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { ExpressionInput } from "@/components/editor/expression";
import { LlmConfigSelector } from "@/components/llm-config/llm-config-selector";
import {
  procedureBookOptionsQuery,
  type ProcedureBookSummary,
} from "@/lib/api/procedure-books";
import type { IntegrationDto } from "@/lib/api/integrations";
import { knowledgeBaseOptionsQuery } from "@/lib/api/knowledge-bases";
import { useT } from "@/lib/i18n";
import { translateGraphWarning } from "@/lib/i18n/backend-labels";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useEditorStore } from "@/lib/stores/editor-store";
import {
  backendGraphWarningsForConfig,
  CONNECTION_PERMISSION_RULE_ID,
  type GraphWarningResult,
} from "@/lib/stores/backend-graph-warnings";
import { useIntegrationPickBlocked } from "@/lib/integrations/use-integration-pick-blocked";
import { formatDate } from "@/lib/utils/date";
import { buildWorkspaceHref } from "@/lib/workspace/href";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import {
  CheckboxField,
  FieldGroup,
  NumberField,
  SectionTitle,
} from "./shared";
import {
  IntegrationSelector,
  integrationListQuery,
} from "./integration-selector";
import { SopAgentWorkflowsSection } from "./sop-agent-workflows";
import { WorkspaceOptionSelect } from "./workspace-option-select";

/**
 * SOP 에이전트 노드 설정 패널. 화면의 기준은 NERV CLE-NODE-SOP-CONFIG 「설정 화면」이다.
 * 절차집 · 연결 · 지식 저장소 · 워크플로우 · 모델 · 고객 식별 · 한도 · 대화 넘기기 · 승인 처리 아홉 묶음을 차례로 그린다. 지식 저장소
 * 묶음은 고른 절차집이 지식 저장소에서 찾을 때만(CLE-NODE-SOP-KB 「설정 화면」), 워크플로우 묶음은 고른 절차집에 워크플로우
 * 바인딩이 있을 때만 그린다(CLE-NODE-SOP-WF 「설정 화면」).
 *
 * 연결 칸(`integration-selector` 위젯)은 auto-form 이 그리지 못해 수작업 폼 트랙에 둔다(REQ-NODEUI-037).
 */

type Config = Record<string, unknown>;

/** 연결 묶음에 그리는 서비스 유형과 순서. 절차집이 쓰지 않는 유형은 숨긴다. */
const CONNECTION_SERVICES = ["http", "cafe24", "makeshop", "email", "webhook", "mcp"] as const;
type ConnectionService = (typeof CONNECTION_SERVICES)[number];

/** 스키마(`sop-agent.schema.ts`)의 한도 기본값. 값이 없는 노드도 실행 때 이 값을 쓴다. */
const LIMIT_DEFAULTS = {
  maxTransitionsPerTurn: 10,
  maxTurns: 30,
  toolTimeoutSec: 30,
} as const;

/** 스키마의 `approvalTimeoutHours` 기본값과 범위. */
const APPROVAL_TIMEOUT_HOURS = { default: 24, min: 1, max: 72 } as const;

/** 스키마의 `ragThreshold` 기본값. */
const DEFAULT_RAG_THRESHOLD = 0.7;

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readConnections(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, id] of Object.entries(value)) {
    if (typeof id === "string" && id !== "") out[key] = id;
  }
  return out;
}

function hasBaseUrl(integration: IntegrationDto): boolean {
  const baseUrl = integration.credentials?.base_url;
  return typeof baseUrl === "string" && baseUrl.trim() !== "";
}

/** HTTP 바인딩은 경로만 적고 주소는 연결의 기준 URL 에서 받으므로 기준 URL 이 있는 통합만 받는다. */
function connectionFilter(
  service: ConnectionService,
): ((integration: IntegrationDto) => boolean) | undefined {
  return service === "http" ? hasBaseUrl : undefined;
}

function servicesOf(
  book: ProcedureBookSummary | undefined,
): ConnectionService[] {
  const used = new Set(book?.latestVersion?.services ?? []);
  return CONNECTION_SERVICES.filter((service) => used.has(service));
}

/**
 * 절차집을 고를 때 비어 있는 연결 칸 가운데 쓸 수 있는 통합이 하나뿐인 유형을 그 통합으로 채운다.
 * 이미 고른 연결은 지우지도 덮어쓰지도 않는다(CLE-NODE-SOP-CONFIG 「설정 화면」).
 * 통합 목록이 아직 없는(대기 중이거나 실패한) 유형은 채우지 않는다.
 */
export function computeAutoFilledConnections(
  book: ProcedureBookSummary,
  listsByService: Partial<Record<ConnectionService, IntegrationDto[]>>,
  isBlocked: (integration: IntegrationDto) => boolean,
  connections: Record<string, string>,
): Record<string, string> {
  const next = { ...connections };
  for (const service of servicesOf(book)) {
    if (next[service]) continue;
    const listed = listsByService[service];
    if (!listed) continue;
    const filter = connectionFilter(service);
    const eligible = listed.filter(
      (i) => !isBlocked(i) && (filter ? filter(i) : true),
    );
    if (eligible.length === 1) next[service] = eligible[0].id;
  }
  return next;
}

/**
 * 연결 칸 아래에 보일 권한 부족 경고(`sop_agent:connection-permission`)를 서비스 유형별로 고른다
 * (CLE-NODE-SOP-CONFIG 「설정 화면」). 경고는 저장된 노드 config 로 판정했으므로 store 의 노드 config 와 맞을 때만 쓰고,
 * 패널에서 그 연결 칸을 다른 통합으로 바꿨으면 `변경 저장` 전이어도 숨긴다.
 */
function useConnectionPermissionWarnings(
  draftConnections: Record<string, string>,
): Partial<Record<ConnectionService, GraphWarningResult>> {
  const nodeId = useEditorStore((s) => s.selectedNodeId);
  const backendGraphWarnings = useEditorStore((s) => s.backendGraphWarnings);
  const savedConfig = useEditorStore((s) =>
    nodeId
      ? (
          s.nodes.find((n) => n.id === nodeId)?.data as
            | { config?: unknown }
            | undefined
        )?.config
      : undefined,
  );
  return useMemo(() => {
    const byService: Partial<Record<ConnectionService, GraphWarningResult>> =
      {};
    if (!nodeId) return byService;
    const savedConnections = readConnections(
      (savedConfig as Config | undefined)?.connections,
    );
    for (const warning of backendGraphWarningsForConfig(
      backendGraphWarnings,
      nodeId,
      savedConfig,
    )) {
      if (warning.ruleId !== CONNECTION_PERMISSION_RULE_ID) continue;
      const service = CONNECTION_SERVICES.find(
        (s) => s === warning.params?.service,
      );
      if (!service) continue;
      if (draftConnections[service] !== savedConnections[service]) continue;
      byService[service] = warning;
    }
    return byService;
  }, [nodeId, backendGraphWarnings, savedConfig, draftConnections]);
}

export function SopAgentConfig({
  config,
  onChange,
}: {
  config: Config;
  onChange: (config: Config) => void;
}) {
  const t = useT();
  const isBlocked = useIntegrationPickBlocked();

  const procedureBookId = readString(config.procedureBookId);
  const savedBookName = readString(config.procedureBookName);
  const connections = readConnections(config.connections);

  const booksQuery = useQuery({
    ...procedureBookOptionsQuery,
    staleTime: 30_000,
  });
  const books = booksQuery.data?.items ?? [];
  const selectedBook = books.find((b) => b.id === procedureBookId);
  const booksLoaded = booksQuery.isSuccess;
  const bookMissing = booksLoaded && procedureBookId !== "" && !selectedBook;

  // 연결 자동 채움에 쓴다. 선택기와 같은 쿼리라 캐시를 함께 쓴다.
  const integrationQueries = useQueries({
    queries: CONNECTION_SERVICES.map((service) =>
      integrationListQuery([service]),
    ),
  });

  const update = (patch: Config) => onChange({ ...config, ...patch });

  const writeConnections = (next: Record<string, string>) => {
    update({ connections: next });
  };

  const setConnection = (service: ConnectionService, integrationId: string) => {
    const next = { ...connections };
    if (integrationId === "") delete next[service];
    else next[service] = integrationId;
    writeConnections(next);
  };

  const selectBook = (id: string) => {
    if (id === "") {
      const rest: Config = { ...config, procedureBookId: "" };
      delete rest.procedureBookName;
      onChange(rest);
      return;
    }
    const book = books.find((b) => b.id === id);
    if (!book) return;
    const listsByService: Partial<Record<ConnectionService, IntegrationDto[]>> =
      {};
    CONNECTION_SERVICES.forEach((service, index) => {
      listsByService[service] = integrationQueries[index]?.data?.data;
    });
    const nextConnections = computeAutoFilledConnections(
      book,
      listsByService,
      isBlocked,
      connections,
    );
    const patch: Config = {
      procedureBookId: book.id,
      procedureBookName: book.name,
    };
    const filled = Object.keys(nextConnections).some(
      (service) => nextConnections[service] !== connections[service],
    );
    if (filled) patch.connections = nextConnections;
    update(patch);
  };

  const services = servicesOf(selectedBook);
  const workflowLabels = selectedBook?.latestVersion?.workflowLabels ?? [];
  const permissionWarnings = useConnectionPermissionWarnings(connections);

  return (
    <div className="flex flex-col gap-3">
      <BookSection
        booksQuery={booksQuery}
        books={books}
        selectedBook={selectedBook}
        procedureBookId={procedureBookId}
        savedBookName={savedBookName}
        bookMissing={bookMissing}
        onSelect={selectBook}
      />
      <SectionTitle>
        {t("nodeConfigs.sopAgent.groups.connections")}
      </SectionTitle>
      <ConnectionsBody
        procedureBookId={procedureBookId}
        selectedBook={selectedBook}
        bookMissing={bookMissing}
        services={services}
        connections={connections}
        permissionWarnings={permissionWarnings}
        onSelect={setConnection}
      />
      {selectedBook?.latestVersion?.usesKnowledgeBase && (
        <KnowledgeBaseSection config={config} update={update} />
      )}
      {workflowLabels.length > 0 && (
        <SopAgentWorkflowsSection
          labels={workflowLabels}
          value={config.workflows}
          onChange={(workflows) => update({ workflows })}
        />
      )}
      <ModelsSection config={config} update={update} />
      <IdentitySection />
      <LimitsSection config={config} update={update} />
      <PassingSection config={config} update={update} />
      <ApprovalSection config={config} update={update} />
    </div>
  );
}

function BookSection({
  booksQuery,
  books,
  selectedBook,
  procedureBookId,
  savedBookName,
  bookMissing,
  onSelect,
}: {
  booksQuery: UseQueryResult<{ items: ProcedureBookSummary[] }>;
  books: ProcedureBookSummary[];
  selectedBook: ProcedureBookSummary | undefined;
  procedureBookId: string;
  savedBookName: string;
  bookMissing: boolean;
  onSelect: (id: string) => void;
}) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const slug = useWorkspaceSlug();
  const bookSelectId = useId();
  const booksLoaded = booksQuery.isSuccess;
  const bookPlaceholder = booksQuery.isPending
    ? t("nodeConfigs.sopAgent.book.loading")
    : t("nodeConfigs.sopAgent.book.placeholder");
  const missingLabel = `${savedBookName || procedureBookId.slice(0, 8)}${t(
    "nodeConfigs.sopAgent.book.missingSuffix",
  )}`;
  return (
    <>
      <SectionTitle>{t("nodeConfigs.sopAgent.groups.book")}</SectionTitle>
      <FieldGroup
        label={t("nodeConfigs.sopAgent.book.label")}
        htmlFor={bookSelectId}
        required
      >
        <select
          id={bookSelectId}
          value={procedureBookId}
          onChange={(e) => onSelect(e.target.value)}
          aria-required
          className="h-8 rounded-md border border-[hsl(var(--input))] bg-transparent px-2 text-xs text-[hsl(var(--foreground))]"
        >
          <option value="">{bookPlaceholder}</option>
          {books.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
          {bookMissing && (
            <option value={procedureBookId}>{missingLabel}</option>
          )}
        </select>
      </FieldGroup>
      {booksQuery.isError && (
        <p className="text-[11px] text-[hsl(var(--destructive))]">
          {t("nodeConfigs.sopAgent.book.loadFailed")}
        </p>
      )}
      {booksLoaded && books.length === 0 && (
        <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
          {t("nodeConfigs.sopAgent.book.empty")}
        </p>
      )}
      {selectedBook && (
        <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
          {selectedBook.latestVersion
            ? t("nodeConfigs.sopAgent.book.latestVersion", {
                version: selectedBook.latestVersion.version,
                date: formatDate(
                  selectedBook.latestVersion.approvedAt,
                  "date",
                  locale,
                ),
              })
            : t("nodeConfigs.sopAgent.book.noApprovedVersion")}
        </p>
      )}
      {procedureBookId && !bookMissing && (
        <Link
          href={buildWorkspaceHref(slug, `/procedure-books/${procedureBookId}`)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-[hsl(var(--primary))] hover:underline"
        >
          {t("nodeConfigs.sopAgent.book.editLink")}
          <ExternalLink size={12} aria-hidden="true" />
        </Link>
      )}
    </>
  );
}

/** 이 노드가 찾아볼 지식 저장소와 점수 하한. 고르지 않은 저장소를 저절로 채우지 않는다. */
function KnowledgeBaseSection({
  config,
  update,
}: {
  config: Config;
  update: (patch: Config) => void;
}) {
  const t = useT();
  const slug = useWorkspaceSlug();
  const query = useQuery({ ...knowledgeBaseOptionsQuery, staleTime: 30_000 });
  const items = query.data?.items ?? [];
  return (
    <>
      <SectionTitle>
        {t("nodeConfigs.sopAgent.groups.knowledgeBase")}
      </SectionTitle>
      <WorkspaceOptionSelect
        label={t("nodeConfigs.sopAgent.knowledgeBase.label")}
        hint={t("nodeConfigs.sopAgent.knowledgeBase.customerNotice")}
        value={readString(config.knowledgeBaseId)}
        onChange={(id) => update({ knowledgeBaseId: id })}
        items={items}
        status={query.status}
        texts={{
          placeholder: t("nodeConfigs.sopAgent.knowledgeBase.placeholder"),
          loading: t("nodeConfigs.sopAgent.knowledgeBase.loading"),
          missingSuffix: t("nodeConfigs.sopAgent.knowledgeBase.missingSuffix"),
        }}
      />
      {query.isError && (
        <p className="text-[11px] text-[hsl(var(--destructive))]">
          {t("nodeConfigs.sopAgent.knowledgeBase.loadFailed")}
        </p>
      )}
      {query.isSuccess && items.length === 0 && (
        <>
          <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
            {t("nodeConfigs.sopAgent.knowledgeBase.empty")}
          </p>
          <Link
            href={buildWorkspaceHref(slug, "/knowledge-bases")}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-[hsl(var(--primary))] hover:underline"
          >
            {t("nodeConfigs.sopAgent.knowledgeBase.link")}
            <ExternalLink size={12} aria-hidden="true" />
          </Link>
        </>
      )}
      <NumberField
        label={t("nodeConfigs.sopAgent.knowledgeBase.threshold")}
        value={readNumber(config.ragThreshold, DEFAULT_RAG_THRESHOLD)}
        onChange={(v) => update({ ragThreshold: v })}
        onClear={() => update({ ragThreshold: undefined })}
        min={0}
        max={1}
        step={0.05}
        hint={t("nodeConfigs.sopAgent.knowledgeBase.thresholdHint")}
      />
    </>
  );
}

function ModelsSection({
  config,
  update,
}: {
  config: Config;
  update: (patch: Config) => void;
}) {
  const t = useT();
  return (
    <>
      <SectionTitle>{t("nodeConfigs.sopAgent.groups.models")}</SectionTitle>
      <LlmConfigSelector
        label={t("nodeConfigs.sopAgent.models.judgeConfig")}
        value={readString(config.llmConfigId)}
        onChange={(v) => update({ llmConfigId: v })}
      />
      <ExpressionInput
        label={t("nodeConfigs.sopAgent.models.judgeModel")}
        value={readString(config.model)}
        onChange={(v) => update({ model: v })}
        placeholder={t("nodeConfigs.sopAgent.models.judgeModelPlaceholder")}
      />
      <div className="flex flex-col gap-1">
        <LlmConfigSelector
          label={t("nodeConfigs.sopAgent.models.replyConfig")}
          value={readString(config.replyLlmConfigId)}
          onChange={(v) => update({ replyLlmConfigId: v })}
          emptyOptionLabel={t("nodeConfigs.sopAgent.models.replyConfigEmpty")}
        />
        <span className="text-[10px] text-[hsl(var(--muted-foreground))]">
          {t("nodeConfigs.sopAgent.models.replyHint")}
        </span>
      </div>
      <ExpressionInput
        label={t("nodeConfigs.sopAgent.models.replyModel")}
        value={readString(config.replyModel)}
        onChange={(v) => update({ replyModel: v })}
        placeholder={t("nodeConfigs.sopAgent.models.replyModelPlaceholder")}
        hint={t("nodeConfigs.sopAgent.models.replyModelHint")}
      />
    </>
  );
}

function IdentitySection() {
  const t = useT();
  const slug = useWorkspaceSlug();
  return (
    <>
      <SectionTitle>{t("nodeConfigs.sopAgent.groups.identity")}</SectionTitle>
      <p className="text-xs text-[hsl(var(--foreground))]">
        {t("nodeConfigs.sopAgent.identity.notice")}
      </p>
      <Link
        href={buildWorkspaceHref(slug, "/web-chat")}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 text-xs text-[hsl(var(--primary))] hover:underline"
      >
        {t("nodeConfigs.sopAgent.identity.link")}
        <ExternalLink size={12} aria-hidden="true" />
      </Link>
    </>
  );
}

function LimitsSection({
  config,
  update,
}: {
  config: Config;
  update: (patch: Config) => void;
}) {
  const t = useT();
  return (
    <>
      <SectionTitle>{t("nodeConfigs.sopAgent.groups.limits")}</SectionTitle>
      <NumberField
        label={t("nodeConfigs.sopAgent.limits.maxTransitions")}
        value={readNumber(
          config.maxTransitionsPerTurn,
          LIMIT_DEFAULTS.maxTransitionsPerTurn,
        )}
        defaultValue={LIMIT_DEFAULTS.maxTransitionsPerTurn}
        onChange={(v) => update({ maxTransitionsPerTurn: v })}
        min={1}
        max={50}
      />
      <NumberField
        label={t("nodeConfigs.sopAgent.limits.maxTurns")}
        value={readNumber(config.maxTurns, LIMIT_DEFAULTS.maxTurns)}
        defaultValue={LIMIT_DEFAULTS.maxTurns}
        onChange={(v) => update({ maxTurns: v })}
        min={0}
        max={200}
        hint={t("nodeConfigs.sopAgent.limits.maxTurnsHint")}
      />
      <NumberField
        label={t("nodeConfigs.sopAgent.limits.toolTimeout")}
        value={readNumber(config.toolTimeoutSec, LIMIT_DEFAULTS.toolTimeoutSec)}
        defaultValue={LIMIT_DEFAULTS.toolTimeoutSec}
        onChange={(v) => update({ toolTimeoutSec: v })}
        min={5}
        max={120}
      />
    </>
  );
}

/** 다른 노드와 고객 메시지를 주고받는 스위치 둘. 실행과 같게 `true` 일 때만 켜진 것으로 본다. */
function PassingSection({
  config,
  update,
}: {
  config: Config;
  update: (patch: Config) => void;
}) {
  const t = useT();
  const hint = (text: string) => (
    <p className="text-[11px] text-[hsl(var(--muted-foreground))]">{text}</p>
  );
  return (
    <>
      <SectionTitle>{t("nodeConfigs.sopAgent.groups.passing")}</SectionTitle>
      <div className="flex flex-col gap-1">
        <CheckboxField
          label={t("nodeConfigs.sopAgent.passing.outOfScope")}
          checked={config.outOfScopePort === true}
          onChange={(v) => update({ outOfScopePort: v })}
        />
        {hint(t("nodeConfigs.sopAgent.passing.outOfScopeHint"))}
      </div>
      <div className="flex flex-col gap-1">
        <CheckboxField
          label={t("nodeConfigs.sopAgent.passing.carryOver")}
          checked={config.carryOverMessage === true}
          onChange={(v) => update({ carryOverMessage: v })}
        />
        {hint(t("nodeConfigs.sopAgent.passing.carryOverHint"))}
      </div>
    </>
  );
}

/**
 * 고객이 확정한 승인 수준 action 을 넘길지 승인을 기다릴지. 시한과 역할은 기다릴 때만 쓰므로 그때만 보인다.
 * 넘기기로 되돌려도 두 값은 지우지 않는다.
 */
function ApprovalSection({
  config,
  update,
}: {
  config: Config;
  update: (patch: Config) => void;
}) {
  const t = useT();
  const waits = config.approvalAction === "wait";
  return (
    <>
      <SectionTitle>{t("nodeConfigs.sopAgent.groups.approval")}</SectionTitle>
      <ChoiceSelect
        label={t("nodeConfigs.sopAgent.approval.action")}
        value={waits ? "wait" : "handoff"}
        onChange={(v) => update({ approvalAction: v })}
        options={[
          {
            value: "handoff",
            label: t("nodeConfigs.sopAgent.approval.actionHandoff"),
          },
          { value: "wait", label: t("nodeConfigs.sopAgent.approval.actionWait") },
        ]}
      />
      {waits && (
        <>
          <NumberField
            label={t("nodeConfigs.sopAgent.approval.timeoutHours")}
            value={readNumber(
              config.approvalTimeoutHours,
              APPROVAL_TIMEOUT_HOURS.default,
            )}
            defaultValue={APPROVAL_TIMEOUT_HOURS.default}
            onChange={(v) => update({ approvalTimeoutHours: v })}
            min={APPROVAL_TIMEOUT_HOURS.min}
            max={APPROVAL_TIMEOUT_HOURS.max}
            hint={t("nodeConfigs.sopAgent.approval.timeoutHint")}
          />
          <ChoiceSelect
            label={t("nodeConfigs.sopAgent.approval.approverRole")}
            value={config.approverRole === "admin" ? "admin" : "editor"}
            onChange={(v) => update({ approverRole: v })}
            options={[
              {
                value: "editor",
                label: t("nodeConfigs.sopAgent.approval.roleEditor"),
              },
              {
                value: "admin",
                label: t("nodeConfigs.sopAgent.approval.roleAdmin"),
              },
            ]}
          />
          <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
            {t("nodeConfigs.sopAgent.approval.webchatNotice")}
          </p>
        </>
      )}
    </>
  );
}

/** 이름이 붙은 선택 칸. 공용 `SelectField` 는 이름을 `select` 에 잇지 않아서 이 패널의 절차집 칸처럼 `htmlFor` 로 잇는다. */
function ChoiceSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  const id = useId();
  return (
    <FieldGroup label={label} htmlFor={id}>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 rounded-md border border-[hsl(var(--input))] bg-transparent px-2 text-xs text-[hsl(var(--foreground))]"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </FieldGroup>
  );
}

function ConnectionsBody({
  procedureBookId,
  selectedBook,
  bookMissing,
  services,
  connections,
  permissionWarnings,
  onSelect,
}: {
  procedureBookId: string;
  selectedBook: ProcedureBookSummary | undefined;
  bookMissing: boolean;
  services: ConnectionService[];
  connections: Record<string, string>;
  permissionWarnings: Partial<Record<ConnectionService, GraphWarningResult>>;
  onSelect: (service: ConnectionService, integrationId: string) => void;
}) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const hint = (text: string) => (
    <p className="text-[11px] text-[hsl(var(--muted-foreground))]">{text}</p>
  );

  if (procedureBookId === "") {
    return hint(t("nodeConfigs.sopAgent.connections.selectBookFirst"));
  }
  if (bookMissing) {
    return hint(t("nodeConfigs.sopAgent.connections.bookUnavailable"));
  }
  if (!selectedBook) return null;
  if (!selectedBook.latestVersion) {
    return hint(t("nodeConfigs.sopAgent.connections.needsApproval"));
  }
  if (services.length === 0) {
    return hint(t("nodeConfigs.sopAgent.connections.none"));
  }

  return (
    <>
      {services.map((service) => {
        const permissionWarning = permissionWarnings[service];
        return (
          <div key={service} className="flex flex-col gap-1">
            <IntegrationSelector
              value={connections[service] ?? ""}
              onChange={(id) => onSelect(service, id)}
              serviceTypes={[service]}
              label={t(`nodeConfigs.sopAgent.connections.${service}`)}
              filter={connectionFilter(service)}
            />
            {service === "http" &&
              hint(t("nodeConfigs.sopAgent.connections.httpHint"))}
            {permissionWarning && (
              <p
                role="alert"
                data-testid={`sop-connection-permission-${service}`}
                className="text-[11px] text-amber-700 dark:text-amber-300"
              >
                {translateGraphWarning(permissionWarning, locale)}
              </p>
            )}
          </div>
        );
      })}
    </>
  );
}
