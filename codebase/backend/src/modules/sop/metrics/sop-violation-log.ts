/**
 * 커밋된 SOP 추적 묶음의 1단계 위반 로그. 근거: NERV `CLE-SOP-EVAL` 「제품 지표」, REQ-SOPEVAL-027. 미판정 로그의
 * 근거는 `CLE-SOP-EVAL-TRACE-STORE` 「지운 필드 읽기」, REQ-SOPEVAL-030 이다.
 *
 * 판정은 `sop-violations` 의 순수 함수가 하고 이 파일은 그 결과를 로그로 남긴다. `@nestjs/common` 의 `Logger` 는
 * 이 파일만 쓴다. 그래서 판정과 리포트 계산(`sop-product-metrics` · `sop-metrics-report`)은 Nest 를 불러오지 않는다.
 *
 * 이 파일은 `metrics` 배럴(`index.ts`)에 넣지 않는다. 실행 엔진은 이 파일을 직접 가져온다. 배럴로 가져오는 리포트
 * 스크립트가 로그 때문에 `@nestjs/common` 을 불러오지 않고, 실행 엔진도 로그 때문에 지표 · 리포트를 불러오지 않는다.
 */
import { Logger } from '@nestjs/common';
import {
  findSopStage1Violations,
  type SopStage1Finding,
  type SopViolationEvent,
} from './sop-violations';
import { groupSopEventsByTurn } from './sop-trace-turns';

/** 저장이 커밋된 한 노드 실행의 추적 묶음. `SopTracePayload` 가 이 모양을 채운다. */
export interface SopViolationSource {
  nodeExecutionId: string;
  events: readonly (SopViolationEvent & { turnIndex: number })[];
}

const violationLogger = new Logger('SopViolation');

/**
 * 커밋된 추적 묶음의 위반을 위반마다 error 로그 한 줄로 남기고 그 수를 돌려준다. 크기 상한으로 필드가 지워져
 * 판정하지 못한 미판정은 warn 로그로 남기고 돌려주는 수에 넣지 않는다.
 *
 * 로그에는 위반 종류 · 실행 id · 노드 실행 id · 이벤트 id 만 싣는다. 요청 건 id · principal · 인자 값 같은
 * 고객 식별값과 자격 증명은 싣지 않는다(Task `CLE-T-8PSGT0` 경계). 판정이 실패해도 던지지 않는다.
 * 부르는 쪽이 이미 커밋한 저장과 그 뒤의 발행을 막지 않기 위해서다.
 */
export function logSopTraceViolations(
  executionId: string,
  source: SopViolationSource,
  logger: Pick<Logger, 'error' | 'warn'> = violationLogger,
): number {
  const where = (found: SopStage1Finding) =>
    `kind=${found.kind} executionId=${executionId} nodeExecutionId=${source.nodeExecutionId} eventId=${found.eventId}`;
  try {
    let count = 0;
    for (const turnEvents of groupSopEventsByTurn(source.events)) {
      const { violations, undecided } = findSopStage1Violations(turnEvents);
      for (const violation of violations) {
        logger.error(`SOP stage-1 violation ${where(violation)}`);
        count++;
      }
      for (const found of undecided) {
        logger.warn(`SOP stage-1 undecided ${where(found)}`);
      }
    }
    return count;
  } catch (err) {
    logger.error(
      `SOP stage-1 violation check failed executionId=${executionId} nodeExecutionId=${source.nodeExecutionId}`,
      err instanceof Error ? (err.stack ?? err.message) : String(err),
    );
    return 0;
  }
}
