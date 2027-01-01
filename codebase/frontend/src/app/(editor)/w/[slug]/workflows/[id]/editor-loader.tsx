"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { WorkflowEditor } from "@/components/editor/workflow-editor";
import { useEditorStore } from "@/lib/stores/editor-store";
import { dismissSaveFailure } from "@/lib/stores/save-failure";
import { serverErrorMessage } from "@/lib/api/server-error-messages";
import { workflowsApi } from "@/lib/api/workflows";
import type { Node, Edge } from "@xyflow/react";
import { getNodeDefinition, loadNodeDefinitions } from "@/lib/node-definitions";
import { dropStaleEdges, enrichEdgesWithPortData } from "@/lib/utils/edge-utils";
import { translate } from "@/lib/i18n/core";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  clearedIntegrationRefLabels,
  takeRestoreClearedIntegrationRefs,
} from "@/lib/integrations/cleared-integration-refs";

interface EditorLoaderProps {
  workflowId: string;
}

export function WorkflowEditorLoader({ workflowId }: EditorLoaderProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const setWorkflow = useEditorStore((s) => s.setWorkflow);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function load() {
      const currentLocale = useLocaleStore.getState().locale;
      try {
        const [wfRes, nodesRes, edgesRes] = await Promise.all([
          workflowsApi.get(workflowId),
          workflowsApi.getNodes(workflowId),
          workflowsApi.getEdges(workflowId),
          loadNodeDefinitions(),
        ]);

        if (cancelled) return;

        const wf = (wfRes.data.data ?? wfRes.data) as unknown as Record<string, unknown>;
        const rawNodes = (nodesRes.data.data ?? nodesRes.data) as unknown as Array<Record<string, unknown>>;
        const rawEdges = (edgesRes.data.data ?? edgesRes.data) as unknown as Array<Record<string, unknown>>;

        const flowNodes: Node[] = (Array.isArray(rawNodes) ? rawNodes : []).map((n) => {
          const def = getNodeDefinition(n.type as string);
          return {
            id: n.id as string,
            type: "custom",
            position: { x: (n.positionX as number) || 0, y: (n.positionY as number) || 0 },
            data: {
              type: n.type,
              label: n.label || def?.label || n.type,
              category: n.category || def?.category,
              config: n.config || {},
              isDisabled: n.isDisabled || false,
              containerId: (n.containerId as string | null) ?? null,
            },
          };
        });

        const rawFlowEdges: Edge[] = (Array.isArray(rawEdges) ? rawEdges : []).map((e) => ({
          id: e.id as string,
          source: e.sourceNodeId as string,
          sourceHandle: e.sourcePort as string,
          target: e.targetNodeId as string,
          targetHandle: e.targetPort as string,
          type: "custom",
        }));
        // Drop edges whose handles no longer exist on the current node config
        // (e.g. AI Agent switched from single_turn to multi_turn removes "out")
        // so React Flow doesn't log "Couldn't create edge for source handle id"
        // warnings. Surface the drop to the user — the workflow is mutated
        // implicitly, and they'll see it once they save.
        const { edges: liveEdges, dropped } = dropStaleEdges(rawFlowEdges, flowNodes);
        if (dropped.length > 0) {
          toast.warning(
            translate(currentLocale, "editor.autoCleanedEdgesFull", { count: dropped.length }),
          );
        }
        const flowEdges: Edge[] = enrichEdgesWithPortData(liveEdges, flowNodes);

        if (cancelled) return;

        setWorkflow(
          workflowId,
          (wf.name as string) || translate(currentLocale, "editor.untitled"),
          flowNodes,
          flowEdges,
          typeof wf.createdBy === "string" ? wf.createdBy : null,
        );
        // 저장된 그래프의 백엔드 전용 그래프 경고를 한 번 받는다(CLE-WF-WARN 「편집기의 백엔드 전용 경고 표시」).
        // 기다리지 않는다. 실패해도 편집기는 열리고 다음 저장 응답이 목록을 채운다.
        void useEditorStore
          .getState()
          .loadBackendGraphWarnings({ signal: controller.signal });

        // REQ-WFVER-027 — 버전 복원이 다시 불러오기 전에 넘겨 둔 비운 통합 참조를 알린다.
        const restoredLabels = clearedIntegrationRefLabels(
          takeRestoreClearedIntegrationRefs(workflowId),
        );
        if (restoredLabels.length > 0) {
          toast.warning(
            translate(currentLocale, "editor.restoreIntegrationRefsCleared", {
              labels: restoredLabels.join(", "),
            }),
          );
        }
      } catch (err) {
        if (cancelled) return;
        setError(
          serverErrorMessage(
            err,
            (key, params) => translate(currentLocale, key, params),
            translate(currentLocale, "editor.loadFailed"),
          ),
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();

    return () => {
      cancelled = true;
      controller.abort();
      dismissSaveFailure();
      useEditorStore.getState().closeWorkflow(workflowId);
    };
  }, [workflowId, setWorkflow]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-[hsl(var(--primary))] border-t-transparent" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-[hsl(var(--destructive))]">{error}</p>
      </div>
    );
  }

  return <WorkflowEditor />;
}
