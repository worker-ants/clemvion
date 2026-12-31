import { memoryScopeKeyOf } from '../../../modules/agent-memory/memory-scope-key';
import { readExtractionWatermark } from './agent-memory-injection';

/*
 * 멀티턴 AI 노드가 턴마다 다시 읽는 메모리 설정과 한도(CLE-AI-MEMORY, CLE-EXEC-STATE-RESUME 「보존 예외 `_resumeCheckpoint`」).
 *
 * 설정은 첫 턴의 상태에 싣고 다음 턴에는 노드 설정에서 다시 만든다. 두 경로가 같은 함수를 써야 한쪽에만 더한 필드가 다음
 * 턴에 사라지지 않는다. 다시 만들 수 없는 값(평가한 메모리 범위 키, 추출 기준점, 이전 대화를 넣은 기록)만 저장한다.
 */

type Fields = Record<string, unknown>;

const AI_AGENT = 'ai_agent';
const INFORMATION_EXTRACTOR = 'information_extractor';

// 노드 설정 스키마(`ai-agent.schema.ts` · `information-extractor.schema.ts`)의 기본값도 이 상수를 쓴다.
export const DEFAULT_AGENT_MAX_TURNS = 20;
export const DEFAULT_EXTRACTOR_MAX_TURNS = 10;
export const DEFAULT_MAX_TOOL_CALLS = 10;
export const DEFAULT_MAX_COLLECTION_RETRIES = 3;

/**
 * 노드를 한 번 실행하는 동안 허용하는 도구 호출 수. 멀티턴은 대화 전체에서 이어 센다. 0 과 비운 값은 기본값이다. `maxTurns` 의
 * 0(제한 없음)과 뜻이 다르다.
 */
export function maxToolCallsOf(config: Fields): number {
  return (config.maxToolCalls as number) || DEFAULT_MAX_TOOL_CALLS;
}

/** AI 에이전트의 대화 턴 한도. 0 은 제한 없음이다. */
export function agentMaxTurnsOf(config: Fields): number {
  return (config.maxTurns as number) ?? DEFAULT_AGENT_MAX_TURNS;
}

/** 정보 추출기의 대화 턴 한도. 0 은 제한 없음이다. */
export function extractorMaxTurnsOf(config: Fields): number {
  return (config.maxTurns as number) ?? DEFAULT_EXTRACTOR_MAX_TURNS;
}

/** 정보 추출기가 누락 필드를 다시 묻는 횟수. 0 은 제한 없음이다. */
export function maxCollectionRetriesOf(config: Fields): number {
  return (
    (config.maxCollectionRetries as number) ?? DEFAULT_MAX_COLLECTION_RETRIES
  );
}

/** AI 에이전트가 상태에 싣는 메모리 설정. */
export function agentMemorySettingsOf(config: Fields) {
  return {
    memoryStrategy: config.memoryStrategy ?? 'manual',
    memoryTokenBudget: config.memoryTokenBudget,
    memoryKey: config.memoryKey,
    memoryTopK: config.memoryTopK,
    memoryThreshold: config.memoryThreshold,
    memoryTtlDays: config.memoryTtlDays,
    // 회수와 추출이 같은 임베딩 모델을 써야 저장한 벡터와 차원이 맞는다. 빠지면 워크스페이스 기본 모델로 조용히 바뀐다.
    embeddingModelConfigId: config.embeddingModelConfigId as string | undefined,
    summaryModelConfigId: config.summaryModelConfigId as string | undefined,
    extractionModelConfigId: config.extractionModelConfigId as
      string | undefined,
    contextInjectionMode: config.contextInjectionMode,
  };
}

/** 정보 추출기의 메모리 전략. `persistent` 가 아닌 값은 모두 `manual` 로 본다. */
export function extractorMemoryStrategyOf(
  config: Fields,
): 'manual' | 'persistent' {
  return config.memoryStrategy === 'persistent' ? 'persistent' : 'manual';
}

/** 정보 추출기가 상태에 싣는 메모리 설정. 추출은 대화가 끝날 때 한 번 하므로 `persistent` 일 때만 `memoryConfig` 가 있다. */
export function extractorMemorySettingsOf(config: Fields): {
  memoryStrategy: 'manual' | 'persistent';
  memoryConfig?: Fields;
} {
  const memoryStrategy = extractorMemoryStrategyOf(config);
  if (memoryStrategy === 'manual') return { memoryStrategy };
  return {
    memoryStrategy,
    memoryConfig: {
      memoryKey: config.memoryKey,
      llmConfigId: config.llmConfigId,
      model: config.model,
      extractionModelConfigId: config.extractionModelConfigId,
      embeddingModelConfigId: config.embeddingModelConfigId,
      memoryTtlDays: config.memoryTtlDays,
    },
  };
}

/**
 * 노드 설정에서 다시 만들 수 없어 체크포인트와 `_retryState` 에 저장하는 필드. 있는 것만 싣는다.
 *
 * `memoryScopeKey` 는 설정의 `memoryKey` 를 평가하고 정규화한 값이다. `persistent` 일 때 늘 싣고 범위 키로 쓸 값이 없으면
 * `null` 이다. 필드가 아예 없는 행도 있다({@link restoreMemorySettings}).
 */
export function memoryCheckpointFields(state: Fields): Fields {
  // 정보 추출기는 `memoryConfig` 안에, AI 에이전트는 상태 바로 아래에 키를 둔다.
  const memoryConfig = state.memoryConfig as Fields | undefined;
  const watermark = readExtractionWatermark(state);
  return {
    ...(state.memoryStrategy === 'persistent'
      ? { memoryScopeKey: memoryScopeKeyOf((memoryConfig ?? state).memoryKey) }
      : {}),
    ...(watermark !== undefined
      ? { memoryState: { lastExtractionTurnSeq: watermark } }
      : {}),
    ...(state.contextInjection
      ? { contextInjection: state.contextInjection }
      : {}),
  };
}

/** 노드 종류의 메모리 설정을 만드는 함수. 메모리 설정이 없는 노드면 `undefined` 다. */
function memorySettingsBuilderOf(
  nodeType: string,
): ((config: Fields) => Fields) | undefined {
  if (nodeType === AI_AGENT) return agentMemorySettingsOf;
  if (nodeType === INFORMATION_EXTRACTOR) return extractorMemorySettingsOf;
  return undefined;
}

/**
 * 다음 턴의 메모리 설정을 노드 설정에서 다시 만든다. 메모리 설정이 없는 노드에는 아무것도 더하지 않는다.
 *
 * 메모리 범위 키는 저장한 값을 쓴다. 다음 턴에는 노드 입력이 없어서 `{{ $input.… }}` 를 다시 평가하면 빈 값이 되고
 * `c-{{ $input.… }}` 는 모든 고객이 함께 쓰는 키가 된다. 저장한 키가 없으면(저장하기 전의 행, 대기 중에 전략을 바꾼 대화)
 * 표현식이 아닐 때만 설정의 값을 쓴다. 표현식이면 첫 턴의 키를 알 수 없으므로 범위 키가 필요 없는 롤링 요약만 한다.
 * 정보 추출기에는 롤링 요약이 없어서 `manual` 이 된다({@link extractorMemorySettingsOf}).
 */
export function restoreMemorySettings(
  nodeType: string,
  saved: Fields,
  rawConfig: Fields,
  evaluatedConfig: Fields,
): Fields {
  const settingsOf = memorySettingsBuilderOf(nodeType);
  if (!settingsOf) return {};
  if (evaluatedConfig.memoryStrategy !== 'persistent') {
    return settingsOf(evaluatedConfig);
  }
  if ('memoryScopeKey' in saved) {
    return settingsOf({ ...evaluatedConfig, memoryKey: saved.memoryScopeKey });
  }
  const { memoryKey } = rawConfig;
  const isExpression =
    typeof memoryKey === 'string' && memoryKey.includes('{{');
  return settingsOf(
    isExpression
      ? { ...evaluatedConfig, memoryStrategy: 'summary_buffer' }
      : evaluatedConfig,
  );
}

/** 다음 턴의 한도를 노드 설정에서 다시 읽는다. 첫 턴과 같은 기본값을 쓴다. */
export function restoreTurnLimits(nodeType: string, evaluatedConfig: Fields) {
  return {
    maxTurns:
      nodeType === INFORMATION_EXTRACTOR
        ? extractorMaxTurnsOf(evaluatedConfig)
        : agentMaxTurnsOf(evaluatedConfig),
    maxToolCalls: maxToolCallsOf(evaluatedConfig),
  };
}
