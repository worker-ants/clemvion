import {
  buildDefinitionCheckContext,
  SOP_RELATION_MAX_HOPS_DEFAULT,
} from './procedure-book-check-context';
import {
  checkGuides,
  checkIdentifiers,
  checkOntology,
  checkTools,
} from './procedure-book-check-definitions';
import { checkProcedureGraph } from './procedure-book-check-graph';
import {
  DefinitionIssueCollector,
  type ProcedureBookCheckResult,
  summarizeProcedureBookCheck,
} from './procedure-book-check-issues';
import { checkCompiledProcedures } from './procedure-book-check-compiled';
import { checkProcedureDefinitions } from './procedure-book-check-procedures';
import type { ProcedureBookDefinition } from './procedure-book-definition.schema';

/**
 * 승인 검증의 정의 검사. 근거: NERV `CLE-SOP-BOOK-CHECK` 「정의 검사」 · 「결과 형식」.
 *
 * 정규형 정의만 입력으로 받는다. 연결 · 외부 API · LLM · 임베딩 모델을 부르지 않아 같은 정의면 같은 결과다.
 * 바인딩 검사(`binding-*`)는 따로 부르는 함수가 맡는다(「입력과 범위」). 둘을 함께 돌릴 때는 정의 검사 결과의
 * `issues` 뒤에 바인딩 검사 발견을 이어 붙여 {@link summarizeProcedureBookCheck} 로 다시 묶는다.
 */
export interface ProcedureBookDefinitionCheckOptions {
  /** 개념에서 관계를 따라가는 깊이. runner 의 `SOP_RELATION_MAX_HOPS` 와 같은 값을 준다. 기본 2 */
  relationMaxHops?: number;
}

/** 정의 검사를 돌려 발견을 정의 순서로 돌려준다. */
export function checkProcedureBookDefinition(
  definition: ProcedureBookDefinition,
  options: ProcedureBookDefinitionCheckOptions = {},
): ProcedureBookCheckResult {
  const issues = new DefinitionIssueCollector();
  const ctx = buildDefinitionCheckContext(
    definition,
    issues,
    options.relationMaxHops ?? SOP_RELATION_MAX_HOPS_DEFAULT,
  );
  checkIdentifiers(ctx);
  checkOntology(ctx);
  checkTools(ctx);
  checkGuides(ctx);
  checkProcedureDefinitions(ctx);
  checkCompiledProcedures(ctx);
  checkProcedureGraph(ctx);
  return summarizeProcedureBookCheck(issues.issues());
}
