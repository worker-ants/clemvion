/**
 * 노드가 실행 도중 사용자 입력을 기다리는지 정한다(CLE-EXEC-AWAIT 「입력을 기다리는 노드」). 결과를 기다리며 부르는 자식
 * 실행은 입력을 받을 수 없어서 이런 노드가 있는 워크플로우를 부르지 않는다.
 *
 * 순환 판정의 `NODE_ROUTING` 은 포트를 만드는 버튼만 센다. 여기서는 포트가 없는 링크 버튼도 센다. 표시 노드는 버튼이 하나라도
 * 있으면 종류와 상관없이 기다린다.
 */

type NodeConfig = Record<string, unknown>;
type WaitRule = (config: NodeConfig) => boolean;

const always: WaitRule = () => true;
const hasButtons = (value: unknown): boolean => Array.isArray(value) && value.length > 0;
const buttons: WaitRule = (config) => hasButtons(config.buttons);
const multiTurn: WaitRule = (config) => config.mode === 'multi_turn';

/** 정적 모드는 항목마다 적은 버튼을, 그 밖의 모드는 항목이 함께 쓰는 버튼을 쓴다. */
const carousel: WaitRule = (config) => {
  if (buttons(config)) return true;
  if (config.mode !== 'static') return hasButtons(config.itemButtons);
  return (
    Array.isArray(config.items) &&
    config.items.some((item: NodeConfig | null | undefined) => hasButtons(item?.buttons))
  );
};

const WAIT_RULES: ReadonlyMap<string, WaitRule> = new Map<string, WaitRule>([
  ['form', always],
  ['sop_agent', always],
  ['template', buttons],
  ['table', buttons],
  ['chart', buttons],
  ['carousel', carousel],
  ['ai_agent', multiTurn],
  ['information_extractor', multiTurn],
]);

/** 설정에 따라 입력을 기다릴 수 있는 노드 유형. 백엔드 시험이 핸들러와 대조한다. */
export const INPUT_WAIT_NODE_TYPES: readonly string[] = [...WAIT_RULES.keys()];

/**
 * 이 노드가 입력을 기다리는지. 동기 워크플로우 호출은 부르는 워크플로우를 읽어야 알 수 있어서 여기서는 거짓이다.
 * 백엔드 `workflow-input-wait.ts` 가 따라간다.
 */
export function nodeWaitsForInput(node: {
  type: string;
  config?: NodeConfig | null;
}): boolean {
  return WAIT_RULES.get(node.type)?.(node.config ?? {}) ?? false;
}
