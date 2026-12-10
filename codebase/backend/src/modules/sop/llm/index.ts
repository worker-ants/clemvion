/**
 * SOP LLM 어댑터. runner 의 `SopLlmPort` 를 `LlmService.chat` 으로 구현한다.
 * 근거: NERV `CLE-SOP-TURN-LLM`.
 */
export {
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
