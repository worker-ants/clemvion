"use client";

import { HelpCircle } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { DOCS } from "@/lib/docs/links";
import { useT } from "@/lib/i18n";

/** 팔레트에서 도움말을 붙이는 노드 유형. */
export const SOP_AGENT_NODE_TYPE = "sop_agent";

const QUESTION_KEYS = ["q1", "q2", "q3", "q4"] as const;

/**
 * SOP 에이전트 팔레트 항목 옆 도움말. AI 에이전트와 SOP 에이전트 가운데 무엇으로 시작할지 고르는 질문 넷을 보여 준다.
 * 질문은 NERV CLE-SOP 「어느 노드를 쓸까」와 사용자 가이드의 같은 절과 같다.
 *
 * 팔레트 항목은 클릭하면 노드를 더하는 버튼이라 그 안에 두지 않고 옆에 형제로 둔다.
 */
export function SopAgentPaletteHelp({ nodeLabel }: { nodeLabel: string }) {
  const t = useT();
  const docsHref = `${DOCS.nodes.ai}${t("editor.paletteHelp.sopAgent.docsAnchor")}`;
  return (
    <Popover>
      <PopoverTrigger
        aria-label={t("editor.paletteHelp.ariaLabel", { name: nodeLabel })}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-[hsl(var(--muted-foreground))] transition-colors hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
      >
        <HelpCircle size={12} />
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={6}
        className="w-72 p-3 text-xs leading-relaxed"
      >
        <div className="space-y-2 text-[hsl(var(--popover-foreground))]">
          <p className="font-semibold">
            {t("editor.paletteHelp.sopAgent.title")}
          </p>
          <ol className="list-decimal space-y-1 pl-4">
            {QUESTION_KEYS.map((key) => (
              <li key={key}>{t(`editor.paletteHelp.sopAgent.${key}`)}</li>
            ))}
          </ol>
          <p>{t("editor.paletteHelp.sopAgent.verdict")}</p>
          <a
            href={docsHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-block text-[hsl(var(--primary))] underline-offset-2 hover:underline"
          >
            {t("editor.fieldHelpLearnMore")}
          </a>
        </div>
      </PopoverContent>
    </Popover>
  );
}
