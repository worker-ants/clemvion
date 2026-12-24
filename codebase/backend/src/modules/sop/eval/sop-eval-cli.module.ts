import { Module } from '@nestjs/common';
import { LlmEvalCliModule } from '../../llm/eval/llm-eval-cli.module';

/**
 * `eval:sop` 전용 경량 DI 모듈. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「명령」.
 *
 * 이 명령이 쓰는 것은 제품 `LlmService` 뿐이고 [`LlmEvalCliModule`](../../llm/eval/llm-eval-cli.module.ts) 이 준다.
 * `AppModule` 을 부팅하지 않는 이유와 서비스를 직접 등록하는 이유는 그 모듈에 있다.
 */
@Module({
  imports: [LlmEvalCliModule],
  exports: [LlmEvalCliModule],
})
export class SopEvalCliModule {}
