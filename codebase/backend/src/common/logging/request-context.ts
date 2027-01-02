import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';

// 근거: [로깅과 헬스 체크 「로그 형식」](CLE-OBS-LOGGING#로그-형식)

const storage = new AsyncLocalStorage<{ readonly requestId: string }>();

/**
 * 요청 객체로도 찾는다. 라이브러리가 비동기 문맥을 잃어도 예외 필터가 낸 응답과 로그의 요청 ID 가
 * 같아야 해서다. 요청 객체에 필드를 더하지 않으려고 WeakMap 에 둔다.
 */
const requestIds = new WeakMap<object, string>();

/**
 * 요청마다 요청 ID 를 만들어 이후 처리의 문맥에 둔다. 본문 파서가 낸 오류에도 같은 ID 가 붙도록
 * 가장 먼저 등록한다. 클라이언트가 보낸 요청 ID 헤더는 읽지 않는다.
 */
export function requestContextMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const requestId = uuidv4();
  requestIds.set(req, requestId);
  storage.run({ requestId }, next);
}

/** 지금 처리 중인 HTTP 요청의 ID. 요청 밖(워커 · 부팅 · 웹소켓)이면 `undefined` 다. */
export function currentRequestId(request?: unknown): string | undefined {
  const known =
    typeof request === 'object' && request !== null
      ? requestIds.get(request)
      : undefined;
  return known ?? storage.getStore()?.requestId;
}
