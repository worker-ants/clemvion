/**
 * SOP 제품 지표와 1단계 위반. 근거: NERV `CLE-SOP-EVAL` 「제품 지표」, REQ-SOPEVAL-026 · REQ-SOPEVAL-027.
 *
 * `sop/` 밖의 코드(실행 엔진의 위반 로그, `report:sop-metrics` 스크립트)는 이 배럴로 가져온다.
 * 판정 · 계산 · 리포트는 Nest 에 기대지 않고, `@nestjs/common` 은 위반 로그(`sop-violation-log`)만 쓴다.
 */
export * from './sop-violations';
export * from './sop-violation-log';
export * from './sop-product-metrics';
export * from './sop-metrics-args';
export * from './sop-metrics-report';
