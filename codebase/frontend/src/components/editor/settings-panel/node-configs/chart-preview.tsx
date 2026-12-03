"use client";

import { useMemo } from "react";
import { useEditorStore } from "@/lib/stores/editor-store";
import { useExecutionStore, selectSortedNodeResults } from "@/lib/stores/execution-store";
import { ChartContent } from "@/components/editor/run-results/renderers/presentation-renderers";
import { useT, type TranslationKey } from "@/lib/i18n";
import { SectionTitle } from "./shared";
import { toChartPreviewPoints } from "./chart-preview-data";

/** 선택한 노드의 가장 늦게 시작한 실행 입력. 실행 입력이 없으면 `undefined` 다. */
function useLastRunInput(): unknown {
  const selectedNodeId = useEditorStore((s) => s.selectedNodeId);
  const nodeResults = useExecutionStore((s) => s.nodeResults);
  return useMemo<unknown>(() => {
    if (!selectedNodeId) return undefined;
    // Transform Preview 와 같이 시작 시각 순으로 정렬한 목록을 뒤에서부터 본다.
    const sorted = selectSortedNodeResults(nodeResults);
    for (let i = sorted.length - 1; i >= 0; i--) {
      if (sorted[i].nodeId === selectedNodeId && sorted[i].inputData !== undefined) {
        return sorted[i].inputData;
      }
    }
    return undefined;
  }, [selectedNodeId, nodeResults]);
}

/**
 * Chart 설정 화면 Preview(CLE-NODE-CHART 설정 화면). 마지막 실행 입력을 지금 설정으로 집계해
 * 실행 결과 드로어와 같은 렌더러로 그린다. 그릴 수 없으면 차트 대신 안내 한 줄을 보인다.
 */
export function ChartPreview({ config }: { config: Record<string, unknown> }) {
  const t = useT();
  const lastRunInput = useLastRunInput();
  const points = useMemo(
    () => (lastRunInput === undefined ? undefined : toChartPreviewPoints(lastRunInput, config)),
    [lastRunInput, config],
  );

  const notice = (key: TranslationKey) => (
    <p className="text-[10px] text-[hsl(var(--muted-foreground))]">{t(key)}</p>
  );

  let body: React.ReactNode;
  if (points === undefined) {
    body = notice("nodeConfigs.presentation.chartPreviewNoRun");
  } else if (points === null) {
    body = notice("nodeConfigs.presentation.chartPreviewLegacyDataSource");
  } else if (points.length === 0) {
    // 렌더러는 빈 데이터에서 출력 JSON 을 보여 준다. Preview 의 데이터는 화면에서 만든 값이라
    // JSON 에 더 볼 것이 없어서 안내 한 줄로 대신한다.
    body = notice("nodeConfigs.presentation.chartPreviewEmpty");
  } else {
    body = (
      <>
        {notice("nodeConfigs.preview.usingLastRunInput")}
        {notice("nodeConfigs.preview.expressionHint")}
        <ChartContent data={{ data: points }} config={config} />
      </>
    );
  }

  return (
    <div className="flex flex-col gap-2" data-testid="chart-preview">
      <SectionTitle>{t("nodeConfigs.preview.title")}</SectionTitle>
      {body}
    </div>
  );
}
