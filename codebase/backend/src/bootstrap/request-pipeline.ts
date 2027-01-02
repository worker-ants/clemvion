import type { INestApplication } from '@nestjs/common';

import { requestContextMiddleware } from '../common/logging/request-context';
import {
  createGlobalBodyParsers,
  createHooksBodyParsers,
  HOOKS_ROUTE_PREFIX,
} from './hooks-body-parser';
import {
  createProcedureBookBodyParser,
  PROCEDURE_BOOK_ROUTE_PREFIX,
} from './procedure-book-body-parser';

/**
 * 요청 ID 미들웨어와 본문 파서를 붙인다. 등록 순서가 동작을 정한다. `bodyParser: false` 로 만든 앱에 쓴다.
 * `main.ts` 와 요청 로그 통합 시험이 함께 부른다.
 */
export function registerRequestPipeline(app: INestApplication): void {
  // 요청 ID 를 만드는 미들웨어. 본문 파서가 낸 오류의 로그와 응답도 같은 ID 를 쓰도록 파서보다 먼저 등록한다.
  app.use(requestContextMiddleware);

  // hooks(1MB)를 먼저 등록해 `/api/hooks/*` 를 1MB 로 파싱(req._body 세팅) → 후행 전역 파서는
  // body-parser 의 idempotency 가드로 hooks 재파싱을 skip. 그 외 라우트는 전역 100KB 적용.
  // 공개 webhook 의 32KB 추가 제한은 PublicWebhookThrottleGuard 가 파싱 후 별도 적용.
  // 근거: [웹훅 요청 제한과 남용 방어 「본문 크기」](CLE-TRIG-WEBHOOK-LIMIT#본문-크기)
  app.use(HOOKS_ROUTE_PREFIX, ...createHooksBodyParsers());
  // 절차집 만들기 · 초안 저장 · 가져오기 · 검증만 1MB 로 읽는다. 나머지 절차집 요청은 그대로 넘겨
  // 아래 전역 파서가 100KB 로 읽는다. 근거: [절차집 화면과 API 「본문 한도는 1MB 다」](CLE-SOP-BOOK-UI#본문-한도는-1mb-다)
  app.use(PROCEDURE_BOOK_ROUTE_PREFIX, createProcedureBookBodyParser());
  app.use(...createGlobalBodyParsers());
}
