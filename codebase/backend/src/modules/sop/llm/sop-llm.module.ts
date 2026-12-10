import { Module } from '@nestjs/common';
import { LlmModule } from '../../llm/llm.module';
import { SopLlmAdapterFactory } from './sop-llm.adapter.factory';

/** SOP LLM 어댑터. 근거: NERV `CLE-SOP-TURN-LLM`. SOP 노드가 `SopLlmAdapterFactory` 로 runner 의 `LlmPort` 를 만든다. */
@Module({
  imports: [LlmModule],
  providers: [SopLlmAdapterFactory],
  exports: [SopLlmAdapterFactory],
})
export class SopLlmModule {}
