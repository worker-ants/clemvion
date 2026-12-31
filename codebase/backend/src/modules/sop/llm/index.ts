/**
 * SOP LLM 어댑터. runner 의 `SopLlmPort` 를 `LlmService.chat` 으로 구현한다. 포트를 거치지 않고 모델을 부르는 작성 실행에는
 * 같은 시한 · 에러 분류 · 재시도 · JSON 답 읽기를 내준다.
 * 근거: NERV `CLE-SOP-TURN-LLM`.
 */
export {
  REAL_CLOCK,
  SopLlmAdapter,
  type SopLlmAdapterClock,
  type SopLlmAdapterOptions,
  type SopLlmCallRecordEvent,
  type SopLlmChatService,
  type SopLlmModelChoice,
} from './sop-llm.adapter';
export { SopLlmAdapterFactory } from './sop-llm.adapter.factory';
export { SopLlmModule } from './sop-llm.module';
export {
  SOP_LLM_CALL_TIMEOUT_MS_DEFAULT,
  sopLlmCallTimeoutMs,
} from './sop-llm.config';
export { classifySopLlmError } from './sop-llm.errors';
export { parseJsonObject } from './sop-llm.output';
export {
  retrySopLlmCall,
  type SopLlmAttempt,
  type SopLlmCallAgain,
} from './sop-llm.retry';
