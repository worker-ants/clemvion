import {
  extractorMaxTurnsOf,
  maxCollectionRetriesOf,
} from '../shared/multi-turn-settings';

/**
 * 정보 추출기의 설정 에코. 정상 · 에러 · 입력 대기 · 재개 출력이 모두 이 함수를 쓴다(CLE-NODE-OUTPUT-ECHO 「명시 나열」 규칙 4).
 * 작성자가 저장한 원본 값을 싣고 설정하지 않은 필드도 키를 둔다. 모드 · 모델 · 두 한도는 실제로 쓰는 기본값을 채운다.
 *
 * 필드는 하나씩 적고 자격 증명은 적지 않는다. `outputSchema` 는 `schema` 로 싣는다. 스키마에 필드를 더하면 여기에도 더한다.
 * 빠뜨리면 `information-extractor-config-echo.spec.ts` 가 실패한다.
 *
 * @param raw 저장된 노드 설정. 원본이 없는 옛 대화 상태면 호출자가 평가된 값을 넘긴다
 * @param used `raw` 에 없을 때 채울 값. 이 실행이 쓴 모드와 모델이다
 */
export function buildInformationExtractorConfigEcho(
  raw: Record<string, unknown>,
  used: { mode: 'single_turn' | 'multi_turn'; model: unknown },
): Record<string, unknown> {
  return {
    mode: raw.mode ?? used.mode,
    llmConfigId: raw.llmConfigId,
    model: raw.model ?? used.model,
    inputField: raw.inputField,
    schema: raw.outputSchema,
    examples: raw.examples,
    instructions: raw.instructions,
    maxTurns: extractorMaxTurnsOf(raw),
    maxCollectionRetries: maxCollectionRetriesOf(raw),
    contextScope: raw.contextScope,
    contextScopeN: raw.contextScopeN,
    contextInjectionMode: raw.contextInjectionMode,
    includeToolTurns: raw.includeToolTurns,
    excludeFromConversationThread: raw.excludeFromConversationThread,
    includeSystemContext: raw.includeSystemContext,
    systemContextSections: raw.systemContextSections,
    memoryStrategy: raw.memoryStrategy,
    memoryKey: raw.memoryKey,
    memoryTopK: raw.memoryTopK,
    memoryThreshold: raw.memoryThreshold,
    memoryTtlDays: raw.memoryTtlDays,
    embeddingModelConfigId: raw.embeddingModelConfigId,
    extractionModelConfigId: raw.extractionModelConfigId,
  };
}
