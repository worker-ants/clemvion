import { Logger } from '@nestjs/common';
import type { Dispatcher } from 'undici';

import { findCause } from '../../common/utils/guarded-lookup-dispatcher';
import {
  SSRF_BLOCKED_CLIENT_MESSAGE,
  SsrfBlockedError,
  safeOutboundDispatcher,
} from '../../common/utils/ssrf/outbound-guard';
import { redactSecrets } from '../../shared/utils/sanitize-error-message';
import { outboundBlockReason } from '../../nodes/integration/_ops/http-redirect';
import { clampMessage } from './clamp-message';
import { CONNECTION_TEST_CODES } from './connection-test-codes';
import type { IntegrationTestResult } from './integrations.service';

/**
 * HTTP 로 접속해 보는 연결 테스트(HTTP/REST · 웹훅)가 함께 쓰는 전송([CLE-INT-AUTH] 「HTTP/REST」 · 「Webhook (Outbound)」).
 * 사설망 차단과 대기 상한, 닿지 못했을 때의 결과가 같다.
 */

const logger = new Logger('HttpTestRequest');

/** 연결 테스트 하나의 대기 상한(ms). */
export const HTTP_TEST_TIMEOUT_MS = 10_000;

/** 보낸 요청의 옵션. `dispatcher` 는 Node fetch(undici) 확장이라 DOM 의 `RequestInit` 타입에 없다. */
type TestRequestInit = RequestInit & { dispatcher?: Dispatcher };

/** 차단 결과 — 호출마다 새 객체(호출 사이에 참조를 공유하지 않는다). 차단 원문은 서버 로그에만 남긴다. */
export function blockedResult(reason: string): IntegrationTestResult {
  logger.warn(`SSRF block (http/webhook connection test): ${reason}`);
  return {
    success: false,
    code: CONNECTION_TEST_CODES.HTTP_BLOCKED,
    message: SSRF_BLOCKED_CLIENT_MESSAGE,
  };
}

function connectFailure(message: string): IntegrationTestResult {
  return {
    success: false,
    code: CONNECTION_TEST_CODES.HTTP_CONNECT_FAILED,
    message,
  };
}

/**
 * 전송 오류를 결과에 싣는 문구. 연결 테스트 결과는 자격 증명을 볼 수 없는 멤버에게도 보이므로 자격 증명 꼴의 값을 가린
 * 뒤에 길이를 자른다.
 */
function failureMessage(err: unknown): string {
  return clampMessage(redactSecrets(describeFailure(err)));
}

/** 전송 오류의 원문. 주소가 여럿인 호스트에 모두 닿지 못하면 원인의 문구가 비어 있어서 코드(`ECONNREFUSED`)를 쓴다. */
function describeFailure(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause as { message?: unknown; code?: unknown } | undefined;
  const detail = cause?.message || cause?.code;
  return typeof detail === 'string' ? `${err.message}: ${detail}` : err.message;
}

/**
 * 주소를 검사하고 요청을 보낸 뒤 받은 응답을 `judge` 에 넘긴다. 리다이렉트는 따라가지 않은 채 넘긴다. 던지지 않는다.
 *
 * - SSRF 차단(사전 검사 · 연결할 때 푼 주소) → `HTTP_BLOCKED`. 차단된 host 는 메시지에 싣지 않는다
 * - 이름 풀이 · 연결 · TLS 실패, 시간 초과, 주소 검사의 고장 → `HTTP_CONNECT_FAILED`
 */
export async function sendTestRequest(
  url: string,
  request: Pick<RequestInit, 'method' | 'headers'>,
  judge: (
    response: Response,
    init: TestRequestInit,
  ) => Promise<IntegrationTestResult>,
): Promise<IntegrationTestResult> {
  try {
    // preflight 도 이 `try` 안에서 부른다 — `outboundBlockReason` 은 차단 «판정» 만 사유로 돌리고 가드의 다른 오류는 던지므로,
    // 밖에서 부르면 이 함수가 던져 «던지지 않는다»(`dispatchTest` 의 tester 계약)가 깨진다.
    const preflight = await outboundBlockReason(url);
    if (preflight !== null) return blockedResult(preflight);

    // 대기 신호 하나가 리다이렉트 체인 전체에 걸린다 — 홉이 늘어도 10초를 넘지 않는다. **preflight 뒤에** 만든다 —
    // `AbortSignal.timeout` 은 생성 시점부터 세므로 위에서 만들면 가드의 DNS 조회 시간만큼 전송 예산이 깎인다.
    const init: TestRequestInit = {
      ...request,
      redirect: 'manual',
      signal: AbortSignal.timeout(HTTP_TEST_TIMEOUT_MS),
    };
    // 연결할 때 푼 주소를 노드와 같은 대역표로 다시 판정한다(CLE-T-NESSYD). 위 사전 검사와 연결 사이에 DNS 응답이 바뀌어도
    // 판정을 거치지 않은 주소로는 연결하지 않는다. 리다이렉트 홉은 `init` 을 펼쳐 만들므로 이 옵션을 물려받는다.
    // `ALLOW_PRIVATE_HOST_TARGETS=true` 면 없어서 전역 dispatcher 를 쓴다.
    const connectGuard = safeOutboundDispatcher();
    if (connectGuard) init.dispatcher = connectGuard;
    return await judge(await fetch(url, init), init);
  } catch (err) {
    // 연결 시점 판정이 막으면 fetch 는 `TypeError('fetch failed')` 로 끝나고 판정은 `cause` 에 있다. 사전 검사 차단과
    // 같은 `HTTP_BLOCKED` 로 돌려준다. 막힌 host/IP 는 서버 로그에만 남긴다.
    const connectBlock = findCause(err, SsrfBlockedError);
    if (connectBlock) return blockedResult(connectBlock.message);
    const name = (err as { name?: unknown } | null)?.name;
    return connectFailure(
      name === 'TimeoutError' || name === 'AbortError'
        ? `The request timed out after ${HTTP_TEST_TIMEOUT_MS / 1000} seconds.`
        : failureMessage(err),
    );
  }
}
