import { json, type RequestHandler } from 'express';

/** 본문 파서를 거는 라우트 prefix (`registerRequestPipeline` 이 `app.use(PROCEDURE_BOOK_ROUTE_PREFIX, ...)`). */
export const PROCEDURE_BOOK_ROUTE_PREFIX = '/api/procedure-books';

/**
 * 절차집 만들기 · 초안 저장 · 가져오기 · 검증 요청의 본문 한도(1 MiB). 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-035,
 * `CLE-SOP-BOOK-UI` 「요청」 · Rationale 「본문 한도는 1MB 다」. 나머지 요청은 전역 한도(100KB)를 따른다.
 */
export const PROCEDURE_BOOK_MAX_BODY_BYTES = 1024 * 1024;

/**
 * prefix 아래 경로(`req.path`)와 메서드로 1MB 한도를 걸 요청인지 가린다.
 * `:id` 자리는 한 조각이면 받는다. UUID 형식은 라우트의 `ParseUUIDPipe` 가 본다.
 * 끝의 `/` 하나는 express 기본 라우팅(strict 아님)과 같게 받는다.
 */
const LARGE_BODY_ROUTES: ReadonlyArray<{ method: string; path: RegExp }> = [
  { method: 'POST', path: /^\/?$/ },
  { method: 'PATCH', path: /^\/[^/]+\/?$/ },
  { method: 'POST', path: /^\/[^/]+\/import\/?$/ },
  { method: 'POST', path: /^\/[^/]+\/check\/?$/ },
];

export function isLargeProcedureBookRequest(
  method: string,
  path: string,
): boolean {
  return LARGE_BODY_ROUTES.some(
    (route) => route.method === method && route.path.test(path),
  );
}

/**
 * 절차집의 큰 본문 요청만 1MB 한도로 JSON 을 읽는 파서.
 *
 * 전역 파서보다 **먼저** 건다. 여기서 읽으면 body-parser 가 `req._body` 를 세워 뒤의 전역 파서가 다시 읽지 않는다
 * (`createHooksBodyParsers` 와 같은 방식). 해당하지 않는 요청은 그대로 넘겨 전역 파서가 100KB 로 읽는다.
 * 한도를 넘으면 body-parser 의 413 을 `GlobalExceptionFilter` 가 `PAYLOAD_TOO_LARGE` 로 바꾼다.
 * 절차집 API 는 JSON 만 받으므로 form 파서는 두지 않고, 서명 검증이 없어 원본 바이트도 남기지 않는다.
 */
export function createProcedureBookBodyParser(
  maxBytes: number = PROCEDURE_BOOK_MAX_BODY_BYTES,
): RequestHandler {
  const parse = json({ limit: maxBytes });
  return (req, res, next) => {
    if (!isLargeProcedureBookRequest(req.method, req.path)) {
      next();
      return;
    }
    parse(req, res, next);
  };
}
