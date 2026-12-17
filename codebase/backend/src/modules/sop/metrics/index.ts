/**
 * SOP 제품 지표와 1단계 위반. 근거: NERV `CLE-SOP-EVAL` 「제품 지표」, REQ-SOPEVAL-026 · REQ-SOPEVAL-027.
 *
 * 판정 · 계산 · 인자 파서 · 리포트를 내보낸다. 이 배럴이 불러오는 파일은 Nest 를 불러오지 않는다.
 * `report:sop-metrics` 스크립트는 이 배럴로 가져온다. 스크립트 자체는 DB 설정(`database.config`)을 읽으면서
 * `@nestjs/config` 를 불러온다.
 *
 * 위반 로그(`sop-violation-log`)는 `@nestjs/common` 의 `Logger` 를 써서 이 배럴에 넣지 않는다. 실행 엔진은
 * `sop-violation-log` 를 직접 가져오므로 지표 · 인자 파서 · 리포트를 불러오지 않는다. 이 배럴을 가져오는 곳이
 * `src/scripts` 뿐인지는 `sop-metrics-nest-boundary.spec.ts` 가 검사한다.
 */
export * from './sop-violations';
export * from './sop-product-metrics';
export * from './sop-metrics-args';
export * from './sop-metrics-report';
