import { agentMaxTurnsOf, maxToolCallsOf } from '../shared/multi-turn-settings';

/**
 * AI 에이전트의 설정 에코. 정상 · 조건 · 에러 · 입력 대기 · 재개 출력이 모두 이 함수를 쓴다(CLE-NODE-OUTPUT-ECHO 「명시 나열」
 * 규칙 4). 작성자가 저장한 원본 값을 싣고 설정하지 않은 필드도 키를 둔다. 실행 설정 다섯은 실제로 쓰는 기본값을 채운다.
 *
 * 필드는 하나씩 적고 자격 증명은 적지 않는다. 스키마에 필드를 더하면 여기에도 더한다. 빠뜨리면 `ai-agent-config-echo.spec.ts` 가
 * 실패한다.
 *
 * 한도를 0 으로 저장했으면 에코도 0 이다. 도구 호출 한도 0 은 비운 값과 같아서 실행에는 기본값을 쓴다.
 *
 * @param raw 저장된 노드 설정. 재개한 턴은 {@link echoSourceOf} 로 얻는다
 * @param used `raw` 에 없을 때 채울 값. 이 실행이 쓴 모드와 모델이다
 */
export function buildAiAgentConfigEcho(
  raw: Record<string, unknown>,
  used: { mode: 'single_turn' | 'multi_turn'; model: unknown },
): Record<string, unknown> {
  return {
    mode: raw.mode ?? used.mode,
    llmConfigId: raw.llmConfigId,
    model: raw.model ?? used.model,
    systemPrompt: raw.systemPrompt,
    userPrompt: raw.userPrompt,
    responseFormat: raw.responseFormat ?? 'text',
    jsonSchema: raw.jsonSchema,
    temperature: raw.temperature,
    maxTokens: raw.maxTokens,
    maxTurns: agentMaxTurnsOf(raw),
    maxToolCalls: raw.maxToolCalls ?? maxToolCallsOf({}),
    knowledgeBases: raw.knowledgeBases,
    ragTopK: raw.ragTopK,
    ragThreshold: raw.ragThreshold,
    mcpServers: raw.mcpServers,
    conditions: raw.conditions,
    presentationTools: raw.presentationTools,
    contextScope: raw.contextScope,
    contextScopeN: raw.contextScopeN,
    contextInjectionMode: raw.contextInjectionMode,
    includeToolTurns: raw.includeToolTurns,
    excludeFromConversationThread: raw.excludeFromConversationThread,
    includeSystemContext: raw.includeSystemContext,
    systemContextSections: raw.systemContextSections,
    memoryStrategy: raw.memoryStrategy,
    memoryTokenBudget: raw.memoryTokenBudget,
    memoryKey: raw.memoryKey,
    memoryTopK: raw.memoryTopK,
    memoryThreshold: raw.memoryThreshold,
    memoryTtlDays: raw.memoryTtlDays,
    embeddingModelConfigId: raw.embeddingModelConfigId,
    summaryModelConfigId: raw.summaryModelConfigId,
    extractionModelConfigId: raw.extractionModelConfigId,
    carryOverMessage: raw.carryOverMessage,
  };
}

/**
 * 재개한 턴이 에코할 설정. 엔진은 턴마다 원본 설정을 상태에 싣는다. 원본이 없는 상태면 상태에 남은 한도 · 지식 저장소 · 조건만
 * 싣는다. 대기 · 조건 · 종료 출력이 모두 이 함수를 써야 같은 대화에서 `config` 가 갈리지 않는다.
 */
export function echoSourceOf(
  state: Record<string, unknown>,
): Record<string, unknown> {
  return (
    (state.rawConfig as Record<string, unknown> | undefined) ?? {
      maxTurns: state.maxTurns,
      maxToolCalls: state.maxToolCalls,
      knowledgeBases: state.knowledgeBases,
      conditions: state.conditions,
    }
  );
}
