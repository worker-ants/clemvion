import { buildAiAgentConfigEcho } from './ai-agent/ai-agent-config-echo';
import { buildInformationExtractorConfigEcho } from './information-extractor/information-extractor-config-echo';
import { buildSopAgentConfigEcho } from './sop-agent/sop-agent-output';

type Fields = Record<string, unknown>;

/** 재개하는 노드를 더하면 여기에도 더한다. 빠뜨리면 `conversation-config-echo.spec.ts` 가 실패한다. */
const BUILDERS: Record<string, (raw: Fields, model: unknown) => Fields> = {
  ai_agent: (raw, model) =>
    buildAiAgentConfigEcho(raw, { mode: 'multi_turn', model }),
  information_extractor: (raw, model) =>
    buildInformationExtractorConfigEcho(raw, { mode: 'multi_turn', model }),
  sop_agent: (raw) => buildSopAgentConfigEcho(raw),
};

/**
 * 대화를 이어 가는 노드의 설정 에코를 노드 종류에 맞게 만든다. 재개 출력이 이어받을 직전 대기 출력이 없을 때 엔진이 쓴다. 핸들러가 내는
 * 출력과 같은 함수를 써서 필드가 갈리지 않고 스키마에 없는 키는 싣지 않는다. 대화를 이어 가지 않는 노드면 빈 값이다.
 *
 * @param model 노드 설정에 모델이 없을 때 채울 값. 대화 상태에 남은 모델이다
 */
export function conversationConfigEchoOf(
  nodeType: string,
  raw: Fields,
  model: unknown,
): Fields {
  return BUILDERS[nodeType]?.(raw, model) ?? {};
}
