import type {
  OpContext,
  OpTarget,
} from '../../../nodes/integration/_ops/integration-ops.types';
import type { ProcedureBookBinding } from '../book';
import { idempotencyKeyOf } from './sop-tool-keys';
import type { SopActionKey } from './sop-tool.types';
import {
  SopBindingInvalidError,
  type ValueExpressionContext,
} from './value-expression';

/**
 * 서비스별 바인딩 해석의 모양. 요청 조립 · 응답 읽기 · 권한 범위를 볼 operation 처럼 서비스마다 다른 규칙은 어댑터가 맡는다.
 *
 * 워크플로우 바인딩만 실행 층(`IntegrationOps.run`)을 거치지 않는다. `buildTarget` 이 `OpTarget` 대신
 * {@link WorkflowBindingRequest} 를 돌려주고, 실행기는 연결 확인 · 전송 · 호출 기록의 대상에서 이 서비스를 따로 다룬다.
 * 실행 순서에 걸린 서비스별 확인(Cafe24 회원 ID 출처 · 클레임 상태)도 실행기에 있다.
 *
 * 어댑터는 `http-binding.ts`(HTTP) · `operation-binding.ts`(Cafe24 · MakeShop) · `email-binding.ts` · `webhook-binding.ts` ·
 * `mcp-binding.ts` · `workflow-binding.ts` 에 있고 `binding-adapters.ts` 가 묶는다.
 */

export interface BindingTargetOptions {
  /** 계약 `type` 이 `read` 가 아니다. */
  write: boolean;
  /** 쓰기 계약의 실행 키. `Idempotency-Key` 와 메일의 Message-ID 를 만든다. */
  actionKey?: SopActionKey;
}

/**
 * 쓰기 요청에 싣는 실행 키의 해시.
 *
 * @throws SopBindingInvalidError 실행 키가 없다. 1단계가 먼저 거르므로 여기 닿으면 순서가 어긋난 것이다.
 */
export function writeIdempotencyKey({
  actionKey,
}: BindingTargetOptions): string {
  if (!actionKey) {
    throw new SopBindingInvalidError('write request without action key');
  }
  return idempotencyKeyOf(actionKey);
}

/** 읽은 응답 본문. `ok` 가 거짓이면 본문을 읽지 못했다. `reason` 이 없으면 JSON 이 아닌 본문이다. */
export type BindingBodyRead = (
  { ok: true; body: unknown } | { ok: false; reason?: 'too_large' }
) & {
  /** 읽지 않은 content 의 종류마다 개수(MCP). 없으면 싣지 않는다. */
  droppedContent?: Record<string, number>;
};

/**
 * 워크플로우 바인딩을 푼 요청. 실행 층의 요청(`OpTarget`)이 아니다. 실행기가 이름표를 노드가 고른 워크플로우로 바꾸고 값을 그
 * 워크플로우의 파라미터에 맞춘 뒤 부른다.
 */
export interface WorkflowBindingRequest {
  service: 'workflow';
  /** 이름표. */
  label: string;
  /** 바인딩에 적은 파라미터 이름 전부. 값이 없어 빠진 선택 입력도 든다. */
  names: string[];
  /** 값 식을 푼 파라미터. */
  params: Record<string, unknown>;
}

/** 바인딩 하나를 푼 것. */
export interface ResolvedBinding {
  /** 호출 기록과 결과의 operation 값. */
  readonly operation: string;
  /** operation 자체가 쓰기인가. 읽기 계약을 쓰기 operation 에 묶었는지 볼 때 쓴다. HTTP 는 알 수 없어서 거짓이다. */
  readonly operationWrite: boolean;
  /**
   * 읽기 계약이어도 dry-run 에서 모의 응답으로 대신하는가. 실행 층이 바인딩만 보고 쓰기로 판정하는 호출이다. 모의로 끝난
   * 사전 조회 뒤에 주 호출을 이어 갈지 정할 때 쓴다. 쓰기 계약은 늘 모의라서 이 값을 보지 않는다.
   */
  readonly mocksReadInDryRun: boolean;
  /** 연결을 얻을 때 권한 범위를 볼 Cafe24 operation. null 이면 보지 않는다. */
  readonly scopeOperation: string | null;
  /** 쓰기 주 호출의 실행 문맥에 더하는 값. */
  readonly mainWriteContext: Pick<OpContext, 'rateLimitRetry'>;
  /**
   * 3단계 요청 조립.
   *
   * @throws SopBindingInvalidError 승인 검사가 거르는 바인딩 결함
   * @throws SopBindingInputError 이 바인딩으로 보낼 수 없는 입력 값
   */
  buildTarget(
    ctx: ValueExpressionContext,
    options: BindingTargetOptions,
  ): OpTarget | WorkflowBindingRequest;
  /** 실행 층이 돌려준 응답이나 자식 실행의 최종 출력에서 응답 경로의 뿌리를 읽는다. */
  readBody(raw: unknown): BindingBodyRead;
}

/** 서비스 하나의 바인딩을 푼다. 바인딩이 가리키는 operation 이 없으면 null 이다. */
export type BindingAdapter<B extends ProcedureBookBinding> = (
  binding: B,
) => ResolvedBinding | null;
