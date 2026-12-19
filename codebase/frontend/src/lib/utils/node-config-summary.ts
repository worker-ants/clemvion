import {
  evaluateWarnings,
  renderSummaryTemplate,
  type EvaluatedWarning,
} from "@workflow/node-summary";
import {
  AI_AGENT_NODE_TYPE,
  INFORMATION_EXTRACTOR_NODE_TYPE,
  SOP_AGENT_NODE_TYPE,
  TEXT_CLASSIFIER_NODE_TYPE,
} from "@/lib/node-definitions/node-types";
import { getNodeDefinition } from "@/lib/stores/node-definitions-store";
import { translateBackendWarning } from "@/lib/i18n/backend-labels";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/types";

type NodeConfig = Record<string, unknown>;

export type ConfigSummaryResult = {
  text: string;
  isWarning: boolean;
};

/**
 * Per-call context that the backend cannot evaluate (it has no awareness of
 * workspace-default LLM configs etc.). The summary helper layers this on
 * top of the SSOT warning evaluation so the canvas badge can stay quiet
 * when a default LLM provider exists, even though the backend
 * `*:no-llm-provider` rule still fires (intentional — it remains the safety
 * net for `WORKFLOW_REVIEW_REQUIRED`).
 */
export type SummaryContext = {
  hasDefaultLlmConfig?: boolean;
};

/**
 * AI nodes that pick an LLM provider config (`llmConfigId`).
 *
 * - A backend warningRule with id `<type>:no-llm-provider` is suppressed
 *   from the canvas badge when the workspace has a default LLM config. Keeps
 *   the backend review behavior unchanged — only the canvas surface honors
 *   the context flag. `sop_agent` declares no such rule.
 * - `buildNodeInitialConfig` pre-fills `llmConfigId` with the workspace
 *   default when the node is added (CLE-NODE-SOP-CONFIG for `sop_agent`).
 */
export const LLM_PROVIDER_NODES: ReadonlySet<string> = new Set([
  AI_AGENT_NODE_TYPE,
  TEXT_CLASSIFIER_NODE_TYPE,
  INFORMATION_EXTRACTOR_NODE_TYPE,
  SOP_AGENT_NODE_TYPE,
]);

function isLlmProviderRule(warning: EvaluatedWarning): boolean {
  return warning.id.endsWith(":no-llm-provider");
}

/**
 * Returns the canvas summary for a node, derived purely from its backend
 * SSOT metadata (`warningRules` + `summaryTemplate`).
 *
 * Order:
 *  1. Run `evaluateWarnings(config, def.warningRules)`. If a blocking
 *     warning fires, return `{ text: '⚠ <message>', isWarning: true }`.
 *     For LLM nodes, drop the `*:no-llm-provider` rule from the badge when
 *     `context.hasDefaultLlmConfig` is true (backend review still fires).
 *  2. Otherwise render `def.summaryTemplate` if present.
 *  3. Otherwise return `null` (the canvas hides the body summary).
 *
 * `manual_trigger` is special-cased: it ships parameter slots that are
 * never "configured" in the same sense, so the canvas keeps its previous
 * behavior of rendering nothing.
 */
export function getConfigSummary(
  nodeType: string,
  config: NodeConfig,
  context?: SummaryContext,
  locale: Locale = DEFAULT_LOCALE,
): ConfigSummaryResult | null {
  if (nodeType === "manual_trigger") return null;

  const def = getNodeDefinition(nodeType);

  const warnings = evaluateWarnings(config, def?.warningRules);
  const blocking = warnings.find((w) => {
    if (w.severity !== "blocking") return false;
    if (
      LLM_PROVIDER_NODES.has(nodeType) &&
      isLlmProviderRule(w) &&
      context?.hasDefaultLlmConfig
    ) {
      return false;
    }
    return true;
  });
  if (blocking) {
    const localized =
      translateBackendWarning(blocking.message, locale) ?? blocking.message;
    return { text: `⚠ ${localized}`, isWarning: true };
  }

  return renderSummaryTemplate(def?.summaryTemplate, config);
}

/**
 * Returns the localized messages of the `advisory` warning rules that fire
 * for a node (REQ-MERGE-018). The canvas shows them as a header icon tooltip
 * and keeps the summary line. `getConfigSummary` ignores advisory rules, and a
 * blocking warning wins: this returns `[]` when `getConfigSummary` would
 * return a warning for the same node, so callers need no extra check.
 */
export function getAdvisoryWarnings(
  nodeType: string,
  config: NodeConfig,
  context?: SummaryContext,
  locale: Locale = DEFAULT_LOCALE,
): string[] {
  if (nodeType === "manual_trigger") return [];
  if (getConfigSummary(nodeType, config, context, locale)?.isWarning) return [];
  const def = getNodeDefinition(nodeType);
  return evaluateWarnings(config, def?.warningRules)
    .filter((w) => w.severity === "advisory")
    .map((w) => translateBackendWarning(w.message, locale) ?? w.message);
}

/** Truncates text to maxLen (default 40) with ellipsis. Returns whether truncation occurred. */
export function truncateSummary(
  text: string,
  maxLen = 40,
): { display: string; isTruncated: boolean } {
  if (text.length <= maxLen) return { display: text, isTruncated: false };
  return { display: text.slice(0, maxLen - 1) + "…", isTruncated: true };
}
