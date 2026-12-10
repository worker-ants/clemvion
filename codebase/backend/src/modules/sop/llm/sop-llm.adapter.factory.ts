import { Injectable } from '@nestjs/common';
import { LlmService } from '../../llm/llm.service';
import { SopLlmAdapter, type SopLlmAdapterOptions } from './sop-llm.adapter';

/**
 * SOP LLM 어댑터를 만든다. 노드가 노드 설정의 모델 설정으로 어댑터를 하나 만들어 runner 포트로 넘긴다.
 * 어댑터는 모델 설정을 턴마다 한 번 읽으므로 턴 사이에 바뀐 설정은 다음 턴부터 쓴다.
 */
@Injectable()
export class SopLlmAdapterFactory {
  constructor(private readonly llm: LlmService) {}

  create(options: SopLlmAdapterOptions): SopLlmAdapter {
    return new SopLlmAdapter(this.llm, options);
  }
}
