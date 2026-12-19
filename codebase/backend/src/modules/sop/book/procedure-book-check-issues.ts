/**
 * 승인 검증 결과의 모양과 정의 검사 코드. 근거: NERV `CLE-SOP-BOOK-CHECK` 「결과 형식」 · 「정의 검사」.
 *
 * 바인딩 검사(`binding-*`)는 같은 결과 형식을 쓰지만 코드 목록은 `procedure-book-check-binding-context.ts` 에 따로 둔다.
 * 바인딩 검사 결과는 정의 검사 결과 뒤에 이어 붙인다(「결과 형식」 「순서는 정의 검사 다음 바인딩 검사다」).
 */

/** 정의 검사의 오류 코드. 하나라도 나오면 승인하지 못한다. */
export const PROCEDURE_BOOK_DEFINITION_CHECK_ERRORS = [
  'duplicate-id',
  'reserved-id',
  'bad-procedure-id',
  'identifier-ambiguous',
  'dangling-parent',
  'parent-cycle',
  'bad-identifier',
  'bad-owner',
  'dangling-tool',
  'verify-not-read',
  'dangling-class',
  'dangling-guide',
  'dangling-relation',
  'dangling-edge',
  'guide-embedding-too-long',
  'missing-owner',
  'dangling-owner-class',
  'bad-owner-via',
  'missing-roles',
  'reserved-output-name',
  'dangling-extends',
  'extends-cycle',
  'dangling-next',
  'next-cycle',
  'dangling-fallback',
  'bad-condition',
  'bad-terminal',
  'bad-escalate-condition',
  'action-type-mismatch',
  'cud-without-hitl',
  'retry-without-idempotency',
  'search-without-tool',
  'search-tool-misplaced',
  'escalate-not-stricter',
  'unknown-param-source',
  'unknown-tool-field',
  'unknown-idempotency-field',
  'acquire-not-read',
  'select-not-owner',
  'enum-without-values',
  'label-without-value',
  'ambiguous-value-label',
  'strict-with-llm-acquire',
  'strict-default',
  'outcome-check-on-read',
  'outcome-check-not-read',
  'bad-outcome-condition',
] as const;

/** 정의 검사의 경고 코드. 승인을 막지 않는다. */
export const PROCEDURE_BOOK_DEFINITION_CHECK_WARNINGS = [
  'guide-long',
  'guide-boundary-tag',
  'output-unspecified',
  'unknown-role',
  'ask-internal-identifier',
  'condition-unknown-field',
  'escalate-unknown-field',
  'compose-unknown-source',
  'compose-conversation-shadows-need',
  'unfillable-need',
  'unreachable-procedure',
  'concept-to-non-entry',
  'concept-untraversable',
  'concept-without-procedure',
  'terminal-before-next',
  'missing-unavailable',
] as const;

export type DefinitionCheckErrorCode =
  (typeof PROCEDURE_BOOK_DEFINITION_CHECK_ERRORS)[number];
export type DefinitionCheckWarningCode =
  (typeof PROCEDURE_BOOK_DEFINITION_CHECK_WARNINGS)[number];

export type ProcedureBookCheckSeverity = 'error' | 'warning';

/** 발견의 대상 종류. 정의 안에 놓인 순서대로 적었다. */
export const PROCEDURE_BOOK_CHECK_TARGET_KINDS = [
  'class',
  'instance',
  'relation',
  'edge',
  'procedure',
  'tool',
  'guide',
] as const;

export type ProcedureBookCheckTargetKind =
  (typeof PROCEDURE_BOOK_CHECK_TARGET_KINDS)[number];

/** 승인 검증 발견 하나. 화면은 `kind` · `target` · `path` 로 편집 위치를 찾는다. */
export interface ProcedureBookCheckIssue {
  severity: ProcedureBookCheckSeverity;
  code: string;
  kind: ProcedureBookCheckTargetKind;
  /** 대상 ID. 간선은 `<from>-<name>-><to>`, 순환은 `a → b → a` 다. */
  target: string;
  /** 대상 안의 필드 경로. 정확히 알 때만 싣는다. */
  path?: string;
  /** 한국어 설명 */
  message: string;
}

/** 승인 검증 결과. 초안 저장 · 검증 요청 · 승인이 같은 모양으로 답한다. */
export interface ProcedureBookCheckResult {
  ok: boolean;
  errorCount: number;
  warningCount: number;
  issues: ProcedureBookCheckIssue[];
}

/** 발견을 붙일 대상. `index` 는 그 종류의 목록 안 순번이고 결과를 정의 순서로 늘어놓는 데 쓴다. */
export interface CheckTarget {
  kind: ProcedureBookCheckTargetKind;
  target: string;
  index: number;
}

const KIND_RANK: Readonly<Record<ProcedureBookCheckTargetKind, number>> =
  Object.fromEntries(
    PROCEDURE_BOOK_CHECK_TARGET_KINDS.map((kind, rank) => [kind, rank]),
  ) as Record<ProcedureBookCheckTargetKind, number>;

interface CollectedIssue {
  issue: ProcedureBookCheckIssue;
  rank: number;
  index: number;
  sequence: number;
}

/**
 * 검사 발견을 모은다. 결과는 대상이 정의 안에 놓인 순서(개념 체계의 클래스 · 인스턴스 · 관계 · 간선,
 * 절차, 계약, 안내 문서 순서와 각 목록 안 순번)로 늘어놓는다. 같은 대상의 발견은 낸 순서를 지킨다.
 * 정의 검사와 바인딩 검사가 각자의 코드 목록으로 쓴다.
 */
export class CheckIssueCollector<
  ErrorCode extends string,
  WarningCode extends string,
> {
  private readonly collected: CollectedIssue[] = [];

  error(
    code: ErrorCode,
    at: CheckTarget,
    message: string,
    path?: string,
  ): void {
    this.add('error', code, at, message, path);
  }

  warning(
    code: WarningCode,
    at: CheckTarget,
    message: string,
    path?: string,
  ): void {
    this.add('warning', code, at, message, path);
  }

  /** 정의 순서로 늘어놓은 발견 */
  issues(): ProcedureBookCheckIssue[] {
    return [...this.collected]
      .sort(
        (a, b) =>
          a.rank - b.rank || a.index - b.index || a.sequence - b.sequence,
      )
      .map((entry) => entry.issue);
  }

  private add(
    severity: ProcedureBookCheckSeverity,
    code: string,
    at: CheckTarget,
    message: string,
    path: string | undefined,
  ): void {
    this.collected.push({
      issue: {
        severity,
        code,
        kind: at.kind,
        target: at.target,
        ...(path === undefined ? {} : { path }),
        message,
      },
      rank: KIND_RANK[at.kind],
      index: at.index,
      sequence: this.collected.length,
    });
  }
}

/** 정의 검사 발견을 모은다. */
export class DefinitionIssueCollector extends CheckIssueCollector<
  DefinitionCheckErrorCode,
  DefinitionCheckWarningCode
> {}

/** 발견 목록을 결과 형식으로 묶는다. 정의 검사 결과 뒤에 바인딩 검사 결과를 이어 붙인 목록도 받는다. */
export function summarizeProcedureBookCheck(
  issues: readonly ProcedureBookCheckIssue[],
): ProcedureBookCheckResult {
  const errorCount = issues.filter(
    (issue) => issue.severity === 'error',
  ).length;
  return {
    ok: errorCount === 0,
    errorCount,
    warningCount: issues.length - errorCount,
    issues: [...issues],
  };
}
