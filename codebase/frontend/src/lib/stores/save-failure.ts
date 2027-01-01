/**
 * 캔버스 저장이 거부되거나 실패한 이유를 토스트로 알린다. 표시 규칙의 정본은 NERV CLE-WF-EDITOR 「저장이 거부되거나 실패할 때」
 * (REQ-EDITOR-060 ~ 064)다.
 *
 * 서버 문구는 영문이라 한국어는 공용 매핑(`WARNING_KO` · `ERROR_KO` · 서버 에러 코드 표)이 고른다. 저장 화면에서만 다르게
 * 읽어야 하는 코드는 아래 {@link SAVE_FAILURE_ERROR_KEYS} 가 먼저 고른다(NERV CLE-UI-I18N-BACKEND 규칙 3 · 5).
 *
 * 구조: `describeSaveFailure` 까지는 순수 해석이고 `notifySaveFailure` · `dismissSaveFailure` 만 토스트를 부른다.
 */
import axios from "axios";
import { toast } from "sonner";
import { extractApiDetails, type ApiErrorBody } from "@/lib/api/errors";
import {
  resolveServerError,
  serverErrorMessage,
  type ServerErrorKeyTable,
} from "@/lib/api/server-error-messages";
import {
  translateBackendError,
  translateBackendWarning,
} from "@/lib/i18n/backend-labels";
import { translate, type TFunction } from "@/lib/i18n/core";
import type { Locale } from "@/lib/i18n/types";
import { useLocaleStore } from "./locale-store";

/** 저장 실패 토스트는 한 번에 하나만 보인다. 다시 실패하면 같은 id 로 새 이유가 덮는다. */
export const SAVE_FAILURE_TOAST_ID = "workflow-save-failed";

/** 토스트에 보이는 이유의 최대 줄 수. 나머지는 「그 밖에 N건」으로 줄인다. */
const MAX_REASON_LINES = 5;

/** 저장 화면에서 문구를 따로 정한 에러 코드. 여기 없는 코드는 공용 표와 서버 `message` 로 보인다. */
export const SAVE_FAILURE_ERROR_KEYS = {
  INVALID_TRIGGER_PARAMETERS: "editor.saveFailure.invalidTriggerParameters",
  RESERVED_VARIABLE_NAME: "editor.saveFailure.reservedVariableName",
  DUPLICATE_NODE_LABEL: "editor.saveFailure.duplicateNodeLabel",
  WORKFLOW_VERSION_CONFLICT: "editor.saveFailure.versionConflict",
  PAYLOAD_TOO_LARGE: "editor.saveFailure.payloadTooLarge",
} as const satisfies ServerErrorKeyTable;

interface SentNode {
  id: string;
  type: string;
  label: string;
}

/**
 * 저장 요청에 실어 보낸 캔버스. `details[].field` 의 배열 번호가 이 순서를 가리키므로 편집기의 지금 목록으로 이름을 찾으면
 * 저장하는 사이에 노드를 지웠을 때 다른 노드를 짚는다.
 */
export interface SentCanvas {
  nodes: readonly SentNode[];
  edges: ReadonlyArray<{ sourceNodeId: string; targetNodeId: string }>;
}

export interface SaveFailureReason {
  text: string;
  /** 이유가 가리키는 노드. 연결선이나 워크플로우 전체를 가리키는 이유에는 없다. */
  nodeId?: string;
}

/** 저장에 실패한 워크플로우. */
export interface FailedWorkflow {
  workflowId: string;
  /** 저장을 시작한 때의 이름. */
  workflowName: string;
  /**
   * 「노드 보기」를 눌렀을 때 그 노드로 옮기는 함수. 옮길 수 있는지도 이 함수가 본다. 저장한 워크플로우가 지금 에디터에
   * 열려 있지 않거나 저장 중에 다시 열었으면 주지 않는다. 그때는 제목에 이름을 적고 버튼을 두지 않는다.
   */
  viewNode?: (nodeId: string) => void;
}

/** `details[].field` 가 가리키는 자리. */
interface Place {
  name: string;
  nodeId?: string;
  /** 설정 값이면 `config.` 뒤의 경로. */
  configPath?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const nodeName = (node: SentNode): string => node.label || node.type;

/** `<위치>: <문구> (<덧붙일 값>)`. 빈 자리는 구두점까지 뺀다. */
function reasonLine(place: string, phrase: string, extra?: string): string {
  return `${place ? `${place}: ` : ""}${phrase}${extra ? ` (${extra})` : ""}`;
}

function locate(field: string, sent: SentCanvas, t: TFunction): Place {
  const match = /^(nodes|edges)\[(\d+)\](?:\.(.+))?$/.exec(field);
  if (!match) return { name: field };
  const [, list, index, rest = ""] = match;
  if (list === "nodes") {
    const node = sent.nodes[Number(index)];
    if (!node) return { name: field };
    return {
      name: nodeName(node),
      nodeId: node.id,
      configPath: rest.startsWith("config.")
        ? rest.slice("config.".length)
        : undefined,
    };
  }
  const edge = sent.edges[Number(index)];
  if (!edge) return { name: field };
  const endName = (id: string): string => {
    const node = sent.nodes.find((n) => n.id === id);
    return node ? nodeName(node) : t("editor.saveFailure.missingNode");
  };
  return {
    name: `${endName(edge.sourceNodeId)} → ${endName(edge.targetNodeId)}`,
  };
}

/** 노드 하나를 가리키는 이유. 노드를 찾지 못하면 이름 없이 문구만 보인다. */
function nodeReason(
  node: SentNode | undefined,
  phrase: string,
  extra?: string,
): SaveFailureReason {
  return {
    text: reasonLine(node ? nodeName(node) : "", phrase, extra),
    ...(node && { nodeId: node.id }),
  };
}

/** `detailReasons` 가 이유를 만들 때 쓰는 문구 · 보낸 캔버스 · 언어. */
interface DetailContext {
  phrase: string;
  sent: SentCanvas;
  locale: Locale;
  t: TFunction;
}

/** 코드별로 모양이 다른 `details` 에서 노드 · 연결선마다의 이유를 읽는다. 읽을 것이 없으면 빈 배열이다. */
function detailReasons(
  code: string | undefined,
  details: unknown,
  { phrase, sent, locale, t }: DetailContext,
): SaveFailureReason[] {
  switch (code) {
    case "VALIDATION_ERROR":
      return records(details).flatMap((detail) => {
        const message = translateBackendWarning(text(detail.message), locale);
        if (!message) return [];
        const { name, nodeId, configPath } = locate(
          text(detail.field),
          sent,
          t,
        );
        return [
          {
            text: reasonLine(name, message, configPath),
            ...(nodeId && { nodeId }),
          },
        ];
      });
    case "INVALID_TRIGGER_PARAMETERS": {
      const trigger = sent.nodes.find((n) => n.type === "manual_trigger");
      return records(details).map((detail) =>
        nodeReason(trigger, phrase, text(detail.field)),
      );
    }
    case "RESERVED_VARIABLE_NAME":
      return records(isRecord(details) ? details.offenders : undefined).map(
        (offender) =>
          nodeReason(
            sent.nodes.find((n) => n.id === offender.node),
            phrase,
            text(offender.name),
          ),
      );
    case "DUPLICATE_NODE_LABEL": {
      // 서버와 같은 기준(글자가 모두 같을 때만 같은 이름)으로 겹친 노드를 찾는다. 응답에는 노드 id 가 없다.
      const count = new Map<string, number>();
      for (const { label } of sent.nodes)
        count.set(label, (count.get(label) ?? 0) + 1);
      return sent.nodes
        .filter(({ label }) => (count.get(label) ?? 0) > 1)
        .map((node) => nodeReason(node, phrase));
    }
    default:
      return [];
  }
}

/** 저장 실패를 이유 줄로 바꾼다. 서버가 보낸 순서를 지키고 적어도 한 줄을 돌려준다. */
export function describeSaveFailure(
  error: unknown,
  sent: SentCanvas,
  locale: Locale,
): SaveFailureReason[] {
  const t: TFunction = (key, params) => translate(locale, key, params);
  if (axios.isAxiosError(error) && !error.response)
    return [{ text: t("editor.saveFailure.offline") }];

  const { code } = resolveServerError(error);
  const phrase = serverErrorMessage(
    error,
    t,
    t("editor.saveFailure.unknown"),
    SAVE_FAILURE_ERROR_KEYS,
  );
  const details = axios.isAxiosError<ApiErrorBody>(error)
    ? extractApiDetails(error)
    : undefined;
  const reasons = detailReasons(code, details, { phrase, sent, locale, t });
  if (reasons.length > 0) return reasons;

  if (code === "VALIDATION_ERROR")
    return [{ text: translateBackendWarning(phrase, locale) ?? phrase }];
  if (code === "GRAPH_VALIDATION_FAILED")
    return [{ text: translateBackendError(code, undefined, locale, phrase) }];
  return [{ text: phrase }];
}

/** 마지막으로 띄운 토스트가 알린 워크플로우. 다른 워크플로우의 저장이 성공했을 때 그 토스트를 닫지 않으려고 둔다. */
let notifiedWorkflowId: string | null = null;

/** 저장 실패 토스트를 띄운다. 저절로 닫히지 않고, 사용자가 닫거나 {@link dismissSaveFailure} 를 부르면 닫힌다. */
export function notifySaveFailure(
  error: unknown,
  sent: SentCanvas,
  { workflowId, workflowName, viewNode }: FailedWorkflow,
): void {
  const { locale } = useLocaleStore.getState();
  const reasons = describeSaveFailure(error, sent, locale);
  const lines = [...new Set(reasons.map((reason) => reason.text))];
  const shown = lines.slice(0, MAX_REASON_LINES);
  const rest = lines.length - shown.length;
  if (rest > 0)
    shown.push(translate(locale, "editor.saveFailure.more", { count: rest }));
  const nodeId = reasons.find((reason) => reason.nodeId)?.nodeId;

  const title = viewNode
    ? translate(locale, "editor.saveFailed")
    : translate(locale, "editor.saveFailure.titleWithName", {
        name: workflowName.trim() || translate(locale, "editor.untitled"),
      });

  notifiedWorkflowId = workflowId;
  toast.error(title, {
    id: SAVE_FAILURE_TOAST_ID,
    duration: Infinity,
    closeButton: true,
    description: shown.join("\n"),
    classNames: { title: "wrap-anywhere" },
    descriptionClassName: "whitespace-pre-line wrap-anywhere",
    // 같은 id 로 다시 띄우면 sonner 가 앞 토스트의 값 위에 덮어쓴다. 키를 빼면 앞 이유의 버튼이 남는다.
    action: nodeId && viewNode
      ? {
          label: translate(locale, "editor.saveFailure.viewNode"),
          onClick: (event) => {
            // 버튼을 눌러도 이유는 남긴다(sonner 와 `Providers` 의 클릭 처리가 이 표시를 보고 닫지 않는다).
            event.preventDefault();
            viewNode(nodeId);
          },
        }
      : undefined,
  });
}

/**
 * 저장 실패 토스트를 닫는다. 에디터를 나갈 때는 인자 없이 부르고, 저장이 성공했을 때는 그 워크플로우를 넘긴다. 워크플로우를
 * 넘기면 그 워크플로우의 실패를 알리는 토스트일 때만 닫는다.
 */
export function dismissSaveFailure(workflowId?: string): void {
  if (workflowId !== undefined && workflowId !== notifiedWorkflowId) return;
  notifiedWorkflowId = null;
  toast.dismiss(SAVE_FAILURE_TOAST_ID);
}
