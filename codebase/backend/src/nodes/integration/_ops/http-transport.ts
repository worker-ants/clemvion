import { Logger } from '@nestjs/common';
import type { Dispatcher } from 'undici';
import { findCause } from '../../../common/utils/guarded-lookup-dispatcher.js';
import {
  SSRF_BLOCKED_CLIENT_MESSAGE,
  SSRF_GUARD_FAILED_CLIENT_MESSAGE,
  SsrfBlockedError,
  assertSafeOutboundHostResolved,
  assertSafeOutboundUrl,
  safeOutboundDispatcher,
} from '../../../common/utils/ssrf/outbound-guard.js';
import { ErrorCode } from '../../core/error-codes.js';
import {
  isUpstreamAbort,
  linkUpstreamAbort,
} from '../_base/abort-cascade.util.js';
import { IntegrationError } from '../_base/integration-error.js';
import { toLogError } from '../_base/log-error.util.js';
import type { OpFailure } from './integration-ops.types.js';
import { deadlineMessage, isDeadlineInterruption } from './op-deadline.js';

/**
 * `fetch` 로 요청 하나를 보내는 코드. HTTP 전송 경로(`http-operation.ts`)와 웹훅(`webhook-operation.ts`)이 함께 쓴다.
 * 사설망 차단(보내기 전 · 연결할 때), 요청 시간 한도, 호출자 신호 연결, 예외 분류가 여기 한 벌 있다. 요청 조립, 응답 읽기,
 * 활동 로그는 부르는 쪽이 한다.
 */

// 이 코드가 `http-operation.ts` 에 있던 때의 로거 이름을 그대로 쓴다. 경고 로그를 이 이름으로 찾는 곳이 있다.
const logger = new Logger('HttpOperation');

export const HTTP_TRANSPORT_FAILED = 'HTTP_TRANSPORT_FAILED';

const DEFAULT_TIMEOUT_MS = 30_000;

/** `fetch` 옵션. `dispatcher` 는 Node fetch(undici) 확장이라 DOM 의 `RequestInit` 타입에 없다. */
export type HttpFetchOptions = RequestInit & { dispatcher?: Dispatcher };

/** 전송 단계의 실패. `details` 와 활동 로그는 부르는 쪽이 더한다. */
export type HttpTransportFailure = Pick<
  OpFailure,
  'code' | 'message' | 'requestSent' | 'timedOut'
>;

export type HttpExchangeResult<T> =
  { ok: true; value: T } | { ok: false; failure: HttpTransportFailure };

export interface HttpExchange {
  url: string;
  fetchOptions: HttpFetchOptions;
  /** 호출자 신호. 이유가 `TimeoutError` 면 시한이고 그 밖이면 취소다. */
  signal?: AbortSignal;
  /** 응답 본문까지 읽는 시간 한도. 없으면 30초다. */
  timeoutMs?: number;
  /** 시한 실패 문구에 쓰는 서비스 이름. */
  label: string;
  /** 경고 로그에서 어느 경로인지 가리는 이름(`http-request` 등). */
  site: string;
}

/** 호출자 시한으로 끊긴 결과. 코드는 `HTTP_TRANSPORT_FAILED` 이고 `timedOut: true` 다. */
export function httpDeadlineFailure(
  label: string,
  requestSent: boolean,
): HttpTransportFailure {
  return {
    code: HTTP_TRANSPORT_FAILED,
    message: deadlineMessage(label),
    requestSent,
    timedOut: true,
  };
}

/**
 * 사설망 차단 사전 검사. 호스트 리터럴을 본 뒤 DNS 로 푼 주소를 다시 본다(DNS rebinding). 검사와 연결 사이에
 * DNS 응답이 바뀌는 경우는 연결할 때 dispatcher 가 다시 판정한다. `ALLOW_PRIVATE_HOST_TARGETS=true` 는 가드
 * 안에서 처리한다. 통과하면 `null` 이다.
 */
export async function checkOutboundAddress(
  url: string,
  site: string,
): Promise<HttpTransportFailure | null> {
  try {
    const parsed = assertSafeOutboundUrl(url);
    await assertSafeOutboundHostResolved(parsed.hostname);
    return null;
  } catch (err) {
    // 차단된 host · IP 원문은 서버 경고 로그에만 남긴다. 출력과 활동 로그는 정찰 면을 줄이려고 고정 문구다.
    const detail = err instanceof Error ? err.message : String(err);
    if (!(err instanceof SsrfBlockedError)) {
      // 판정은 `SsrfBlockedError` 하나뿐이다. 그 밖의 오류는 가드의 고장이라 차단으로 보고하지 않는다
      // (CLE-T-E991S1). 리다이렉트 홉의 같은 사건(`outboundBlockReason`)과 코드 · 문구가 같다.
      logger.warn(`SSRF guard failed (${site}): ${detail}`);
      return {
        code: 'INTEGRATION_CALL_FAILED',
        message: SSRF_GUARD_FAILED_CLIENT_MESSAGE,
        requestSent: false,
      };
    }
    logger.warn(`SSRF block (${site}): ${detail}`);
    return {
      code: ErrorCode.HTTP_BLOCKED,
      message: SSRF_BLOCKED_CLIENT_MESSAGE,
      requestSent: false,
    };
  }
}

/**
 * 요청을 보내고 `receive` 로 응답을 처리한다. `receive` 는 리다이렉트를 따르고 본문을 읽는 일까지 맡는다. 시간 한도와
 * 호출자 신호는 `receive` 가 끝날 때까지 살아 있어서 헤더만 오고 본문이 끝나지 않는 서버도 한도에서 끊긴다.
 *
 * 전송 예외는 실패로 바꿔 돌려준다. 취소(호출자 신호가 시한이 아닌 이유로 끊김)는 그대로 던진다. `receive` 가 던진
 * `IntegrationError` 는 그 코드와 문구를 그대로 싣는다.
 */
export async function exchangeHttp<T>(
  exchange: HttpExchange,
  receive: (
    response: Response,
    fetchOptions: HttpFetchOptions,
    own: AbortSignal,
  ) => Promise<T>,
): Promise<HttpExchangeResult<T>> {
  const { url, signal: upstream, label, site } = exchange;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    exchange.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  // 호출자 신호를 이 요청의 controller 에 잇는다([노드 취소 「fetch 자체 타임아웃과의 연쇄」]
  // (CLE-EXEC-CANCEL-NODES#fetch-자체-타임아웃과의-연쇄)). 리스너는 본문까지 읽은 뒤 finally 에서 뗀다.
  // 성공한 요청은 controller 를 abort 하지 않으므로 controller 의 abort 이벤트에 정리를 걸면 리스너가 남는다.
  const unlinkUpstream = linkUpstreamAbort(controller, upstream);
  const fetchOptions: HttpFetchOptions = {
    ...exchange.fetchOptions,
    signal: controller.signal,
    // 리다이렉트는 런타임이 따르지 않는다. 사설 주소로 가는 리다이렉트가 사전 검사를 건너뛰지 못하게 한다.
    redirect: 'manual',
  };
  // 연결할 때 푼 주소를 같은 대역표로 다시 판정한다(CLE-T-BS1WD1). 리다이렉트 홉도 이 옵션을 물려받는다.
  // `ALLOW_PRIVATE_HOST_TARGETS=true` 면 없어서 전역 dispatcher 를 쓴다.
  const connectGuard = safeOutboundDispatcher();
  if (connectGuard) fetchOptions.dispatcher = connectGuard;

  // 첫 요청에 응답을 받았는지. 연결 시점 차단이 첫 요청이면 요청이 나가지 않았다.
  let responded = false;
  try {
    const response = await fetch(url, fetchOptions);
    responded = true;
    return {
      ok: true,
      value: await receive(response, fetchOptions, controller.signal),
    };
  } catch (err: unknown) {
    if (isDeadlineInterruption(err, upstream)) {
      return { ok: false, failure: httpDeadlineFailure(label, true) };
    }
    // 취소는 결과가 아니다. 엔진이 노드 실행의 상태(`cancelled` · `failed`)를 정하도록 그대로 던지고 활동 로그를 남기지
    // 않는다([노드 취소](CLE-EXEC-CANCEL#취소-에러-분류) 규칙 19 · 23). 요청 시간 한도로 끊긴 것은 호출자 신호가 열려
    // 있어서 아래 전송 실패로 간다.
    if (isUpstreamAbort(err, upstream)) throw err;
    // 연결 시점 판정이 막으면 fetch 는 `TypeError('fetch failed')` 로 끝나고 판정은 `cause` 에 있다.
    const connectBlock = findCause(err, SsrfBlockedError);
    if (connectBlock) {
      logger.warn(`SSRF block (${site} connect): ${connectBlock.message}`);
      return {
        ok: false,
        failure: {
          code: ErrorCode.HTTP_BLOCKED,
          message: SSRF_BLOCKED_CLIENT_MESSAGE,
          requestSent: responded,
        },
      };
    }
    // 리다이렉트 홉의 차단 · 가드 고장은 고정 문구의 IntegrationError 로 온다. 전송 실패로 바꾸지 않는다.
    if (err instanceof IntegrationError) {
      return {
        ok: false,
        failure: { code: err.code, message: err.message, requestSent: true },
      };
    }
    // 전송 오류 문구는 URL 자격 증명 등을 품을 수 있어 가려서 낸다.
    return {
      ok: false,
      failure: {
        code: HTTP_TRANSPORT_FAILED,
        message: toLogError(err).message,
        requestSent: true,
      },
    };
  } finally {
    clearTimeout(timer);
    unlinkUpstream();
  }
}
