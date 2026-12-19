"use client";

import { Panel } from "@xyflow/react";
import { useT } from "@/lib/i18n";
import { EDGE_STYLES, type GraphEdgeStyleKey } from "./definition-graph-flow";

const LEGEND_ORDER: GraphEdgeStyleKey[] = ["next", "inherited", "extends", "onBusiness", "parent", "relation"];

/** 절차 그래프의 범례(CLE-SOP-BOOK-UI-GRAPH 「간선」). 캔버스 오른쪽 아래에 간선 종류마다 선 모양을 보인다. */
export function DefinitionGraphLegend() {
  const t = useT();
  return (
    <Panel
      position="bottom-right"
      className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2 text-[11px] shadow-sm"
    >
      <p className="mb-1 font-semibold">{t("procedureBooks.graph.legend")}</p>
      <ul className="space-y-0.5" data-testid="graph-legend">
        {LEGEND_ORDER.map((kind) => {
          const style = EDGE_STYLES[kind];
          return (
            <li key={kind} className="flex items-center gap-2">
              <svg width="28" height="6" aria-hidden="true">
                <line
                  x1="0"
                  y1="3"
                  x2="28"
                  y2="3"
                  stroke={style.stroke}
                  strokeWidth={style.width}
                  strokeDasharray={style.dash}
                />
              </svg>
              {t(`procedureBooks.graph.edges.${kind}`)}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
