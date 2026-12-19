"use client";

import { Button } from "@/components/ui/button";
import { ConfirmModal } from "@/components/ui/confirm-modal";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { useT } from "@/lib/i18n";
import type { ConnectChoice, ConnectMenu } from "./definition-graph-edit";
import type { GraphNode } from "./definition-graph-model";

/** 절차 그래프에서 고치기 전에 여는 연결 메뉴와 지우기 확인(CLE-SOP-BOOK-UI-GRAPH 「그래프에서 고치기」). */

/** 연 연결 메뉴와 캔버스 안 위치 */
export interface OpenConnect {
  menu: ConnectMenu;
  x: number;
  y: number;
}

/** 간선을 끌어 놓은 자리에 여는 연결 메뉴. `connect` 가 없으면 닫혀 있다. */
export function GraphConnectMenu({
  connect,
  onChoose,
  onClose,
}: {
  connect: OpenConnect | null;
  onChoose: (choice: ConnectChoice) => void;
  onClose: () => void;
}) {
  return (
    <Popover open={connect !== null} onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor asChild>
        <span
          className="pointer-events-none absolute h-0 w-0"
          style={{ left: connect?.x ?? 0, top: connect?.y ?? 0 }}
        />
      </PopoverAnchor>
      {connect && (
        <PopoverContent className="w-80 p-3" data-testid="graph-connect-menu">
          <ConnectMenuBody menu={connect.menu} onChoose={onChoose} onCancel={onClose} />
        </PopoverContent>
      )}
    </Popover>
  );
}

function ConnectMenuBody({
  menu,
  onChoose,
  onCancel,
}: {
  menu: ConnectMenu;
  onChoose: (choice: ConnectChoice) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const title = t("procedureBooks.graph.connect.title", { from: menu.source.id, to: menu.target.id });
  return (
    <div className="space-y-2 text-sm" role="menu" aria-label={title}>
      <p className="text-xs font-semibold">{title}</p>
      {menu.options.map((option) => (
        <div key={option.kind} className="space-y-0.5">
          <button
            type="button"
            role="menuitem"
            disabled={option.exists}
            onClick={() => onChoose({ kind: option.kind })}
            className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left hover:bg-[hsl(var(--accent))] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span>{t(`procedureBooks.graph.edges.${option.kind}`)}</span>
            <span className="text-xs text-[hsl(var(--muted-foreground))]">
              {option.exists
                ? t("procedureBooks.graph.connect.exists")
                : option.kind !== "next" && option.current
                  ? t("procedureBooks.graph.connect.current", { value: option.current })
                  : ""}
            </span>
          </button>
          {option.kind === "next" && option.replacesInherited && !option.exists && (
            <p className="px-2 text-xs text-amber-700 dark:text-amber-400">
              {t("procedureBooks.graph.connect.replacesInherited")}
            </p>
          )}
        </div>
      ))}
      <div className="space-y-0.5 border-t border-[hsl(var(--border))] pt-2">
        <p className="px-2 text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.graph.connect.relation")}</p>
        {menu.relations.length === 0 ? (
          <p className="px-2 text-xs">{t("procedureBooks.graph.connect.noRelations")}</p>
        ) : (
          menu.relations.map((relation) => (
            <button
              key={relation.name}
              type="button"
              role="menuitem"
              disabled={relation.exists}
              onClick={() => onChoose({ kind: "relation", relation: relation.name })}
              className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left font-mono text-xs hover:bg-[hsl(var(--accent))] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>{relation.name}</span>
              {relation.exists && (
                <span className="font-sans text-[hsl(var(--muted-foreground))]">
                  {t("procedureBooks.graph.connect.exists")}
                </span>
              )}
            </button>
          ))
        )}
      </div>
      <div className="flex justify-end">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t("procedureBooks.graph.connect.cancel")}
        </Button>
      </div>
    </div>
  );
}

/** 지우려는 노드와 그 ID 를 가리키는 필드 수 */
export interface PendingNodeDelete {
  node: GraphNode;
  count: number;
}

/** 「노드 지우기」 확인. 가리키는 필드가 그대로 남는다고 알린다. */
export function GraphDeleteConfirm({
  pending,
  onConfirm,
  onCancel,
}: {
  pending: PendingNodeDelete | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  return (
    <ConfirmModal
      open={pending !== null}
      title={t("procedureBooks.graph.deleteNodeTitle")}
      message={t("procedureBooks.graph.deleteNodeMessage", {
        id: pending?.node.id ?? "",
        count: pending?.count ?? 0,
      })}
      confirmLabel={t("procedureBooks.graph.deleteNode")}
      cancelLabel={t("procedureBooks.graph.connect.cancel")}
      destructive
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
