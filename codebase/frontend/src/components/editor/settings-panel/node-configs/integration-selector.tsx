import { useId } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { integrationsApi, type IntegrationDto } from "@/lib/api/integrations";
import { useT, type TFunction } from "@/lib/i18n";
import { useIntegrationPickBlocked } from "@/lib/integrations/use-integration-pick-blocked";

/**
 * 서비스 유형별 통합 목록 쿼리. 선택기와 그 목록을 미리 읽는 패널(예: SOP 에이전트 노드의 연결 자동 채움)이
 * 같은 캐시를 쓰도록 키와 조회 함수를 한곳에 둔다.
 */
export function integrationListQuery(serviceTypes: string[]) {
  return {
    queryKey: ["integrations", "list", { serviceTypes }] as const,
    queryFn: () =>
      integrationsApi.list({ serviceType: serviceTypes, limit: 100 }),
    staleTime: 5 * 60 * 1000,
  };
}

interface IntegrationSelectorProps {
  value: string;
  onChange: (value: string) => void;
  /** Service type filter — e.g. `['email']`, `['http']`. */
  serviceTypes: string[];
  label?: string;
  /** Human-readable name for the empty-state CTA (e.g. "Email", "HTTP"). */
  serviceDisplayName?: string;
  /**
   * 목록에 보일 통합을 더 좁힌다. 주지 않으면 `serviceTypes` 의 통합을 모두 보인다.
   * 예: SOP 에이전트 노드의 HTTP 연결은 기준 URL(`credentials.base_url`)이 있는 통합만 받는다.
   */
  filter?: (integration: IntegrationDto) => boolean;
}

export function IntegrationSelector({
  value,
  onChange,
  serviceTypes,
  label,
  serviceDisplayName,
  filter,
}: IntegrationSelectorProps) {
  const t = useT();
  const selectId = useId();
  const { data, isLoading } = useQuery(integrationListQuery(serviceTypes));

  const fetched: IntegrationDto[] = data?.data ?? [];
  const integrations = filter ? fetched.filter(filter) : fetched;
  // REQ-INTMGMT-056 — 워크플로우 작성자가 아니면 자기 개인 통합은 고를 수 없는 항목으로 보인다.
  const isBlocked = useIntegrationPickBlocked();
  const hasBlocked = integrations.some(isBlocked);
  const hasSavedButMissing =
    !isLoading &&
    value !== "" &&
    !integrations.some((i) => i.id === value);
  const empty = !isLoading && integrations.length === 0;
  const displayName = serviceDisplayName ?? serviceTypes[0] ?? "integration";
  const createHref = `/integrations/new?service=${encodeURIComponent(
    serviceTypes[0] ?? "",
  )}&step=auth`;

  return (
    <div className="flex flex-col gap-1">
      <label
        htmlFor={selectId}
        className="text-[11px] font-medium text-[hsl(var(--muted-foreground))]"
      >
        {label ?? t("nodeConfigs.integrationSelector.label")}
      </label>
      <select
        id={selectId}
        className="h-8 w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-2 text-xs focus:outline-none focus:ring-1 focus:ring-[hsl(var(--ring))] disabled:opacity-60"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={isLoading || empty}
      >
        <option value="">
          {isLoading
            ? t("nodeConfigs.integrationSelector.loading")
            : t("nodeConfigs.integrationSelector.select")}
        </option>
        {integrations.map((i) => (
          <option key={i.id} value={i.id} disabled={isBlocked(i)}>
            {isBlocked(i)
              ? `${optionLabel(i, t)} — ${t("nodeConfigs.integrationSelector.notAuthorSuffix")}`
              : optionLabel(i, t)}
          </option>
        ))}
        {hasSavedButMissing && (
          <option value={value}>
            {`${value.slice(0, 8)}${t("nodeConfigs.integrationSelector.missingSuffix")}`}
          </option>
        )}
      </select>
      {hasBlocked && (
        <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
          {t("nodeConfigs.integrationSelector.notAuthorHint")}
        </p>
      )}
      {empty && (
        <Link
          href={createHref}
          className="mt-1 text-[11px] font-medium text-[hsl(var(--primary))] hover:underline"
        >
          {t("nodeConfigs.integrationSelector.createNew", { name: displayName })}
        </Link>
      )}
    </div>
  );
}

function optionLabel(i: IntegrationDto, t: TFunction): string {
  const base = `${i.name} (${i.authType})`;
  if (i.status === "expired" || i.status === "error") {
    return `${base} — ${t("nodeConfigs.integrationSelector.needsAttention")}`;
  }
  return base;
}
