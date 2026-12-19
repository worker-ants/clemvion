import type {
  OpContext,
  OpTarget,
} from '../../../nodes/integration/_ops/integration-ops.types';
import type { ProcedureBookBinding } from '../book';
import type { SopActionKey } from './sop-tool.types';
import type { ValueExpressionContext } from './value-expression';

/**
 * 서비스별 바인딩 해석의 모양. 실행기는 이 인터페이스만 보고 서비스마다 다른 규칙은 어댑터가 맡는다.
 * 어댑터는 `http-binding.ts`(HTTP)와 `operation-binding.ts`(Cafe24 · MakeShop)에 있고 `binding-adapters.ts` 가 묶는다.
 */

export interface BindingTargetOptions {
  /** 계약 `type` 이 `read` 가 아니다. */
  write: boolean;
  /** 쓰기 계약의 실행 키. HTTP 어댑터가 `Idempotency-Key` 를 만든다. */
  actionKey?: SopActionKey;
}

/** 읽은 응답 본문. `ok` 가 거짓이면 본문을 읽지 못했다. */
export type BindingBodyRead = { ok: true; body: unknown } | { ok: false };

/** 바인딩 하나를 푼 것. */
export interface ResolvedBinding {
  /** 호출 기록과 결과의 operation 값. */
  readonly operation: string;
  /** operation 자체가 쓰기인가. 읽기 계약을 쓰기 operation 에 묶었는지 볼 때 쓴다. HTTP 는 알 수 없어서 거짓이다. */
  readonly operationWrite: boolean;
  /** 연결을 얻을 때 권한 범위를 볼 Cafe24 operation. null 이면 보지 않는다. */
  readonly scopeOperation: string | null;
  /** 쓰기 주 호출의 실행 문맥에 더하는 값. */
  readonly mainWriteContext: Pick<OpContext, 'rateLimitRetry'>;
  /**
   * 3단계 요청 조립.
   *
   * @throws SopBindingInvalidError 승인 검사가 거르는 바인딩 결함
   * @throws SopHttpPlaceholderError HTTP 경로 자리표시자에 쓸 값이 없다
   */
  buildTarget(
    ctx: ValueExpressionContext,
    options: BindingTargetOptions,
  ): OpTarget;
  /** 실행 층이 돌려준 응답에서 응답 경로의 뿌리를 읽는다. */
  readBody(raw: unknown): BindingBodyRead;
}

/** 서비스 하나의 바인딩을 푼다. 바인딩이 가리키는 operation 이 없으면 null 이다. */
export type BindingAdapter<B extends ProcedureBookBinding> = (
  binding: B,
) => ResolvedBinding | null;
