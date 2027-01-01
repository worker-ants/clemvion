import {
  type CheckMessageKeyOf,
  type CheckMessageParams,
  formatCheckMessage,
  type ProcedureBookCheckMessageKey,
} from './procedure-book-check-messages';
import type { ProcedureBookConditionProblem } from './procedure-book-condition';
import {
  cutText,
  MAX_CHECK_MESSAGE_LENGTH,
  MAX_DEFINITION_ERRORS,
  MAX_ERROR_PATH_LENGTH,
  MAX_ERROR_VALUE_LENGTH,
  withinErrorBytes,
} from './procedure-book-error-limits';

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
  'search-source-misplaced',
  'search-source-restricted',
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
  'unreadable-default',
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
  'terminal-unfillable-field',
  'missing-unavailable',
] as const;

export type DefinitionCheckErrorCode =
  (typeof PROCEDURE_BOOK_DEFINITION_CHECK_ERRORS)[number];

/** 조건식 문법을 보는 오류 코드. 넷이 같은 문장(`condition-syntax:<reason>`)을 쓴다. */
export const PROCEDURE_BOOK_CONDITION_SYNTAX_CODES = [
  'bad-condition',
  'bad-terminal',
  'bad-escalate-condition',
  'bad-outcome-condition',
] as const satisfies readonly DefinitionCheckErrorCode[];

export type ConditionSyntaxCheckCode =
  (typeof PROCEDURE_BOOK_CONDITION_SYNTAX_CODES)[number];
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
  /** `target` 이 길어서 잘랐으면 `true`. 잘린 마지막 ID 로 대상을 찾으면 안 된다. */
  targetTruncated?: true;
  /** 대상 안의 필드 경로. 정확히 알 때만 싣는다. */
  path?: string;
  /** `path` 가 길어서 잘랐으면 `true` */
  pathTruncated?: true;
  /** 영문 설명. 문장은 `procedure-book-check-messages.ts` 에 있다. */
  message: string;
  /**
   * 설명에 끼운 값과 문장을 가르는 `reason`. 화면이 자기 언어의 문장을 고르고 채우는 데 쓴다. 둘 다 없으면 싣지 않는다.
   * 바인딩의 `params`(외부 호출의 입력)와는 다른 값이다.
   */
  params?: Record<string, string | number>;
}

/**
 * 승인 검증 결과. 초안 저장 · 검증 요청 · 승인이 같은 모양으로 답한다.
 *
 * `ok` 와 두 수는 발견 전부로 정한다. `issues` 에는 한도까지만 담으므로 두 수의 합보다 짧을 수 있다.
 */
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

/**
 * 검사 발견을 낼 때 받는 대상. 만드는 데 드는 비용이 있는 `target` 은 함수로 준다. 수집기는 발견을 담을 때만, 발견을 내는
 * 호출 안에서 그 함수를 부른다.
 */
export type CheckIssueTarget = Omit<CheckTarget, 'target'> & {
  target: string | (() => string);
};

const KIND_RANK: Readonly<Record<ProcedureBookCheckTargetKind, number>> =
  Object.fromEntries(
    PROCEDURE_BOOK_CHECK_TARGET_KINDS.map((kind, rank) => [kind, rank]),
  ) as Record<ProcedureBookCheckTargetKind, number>;

/** 정의 안의 자리. 종류의 순서, 그 종류의 목록 안 순번, 낸 순서 차례로 견준다. */
interface IssuePosition {
  rank: number;
  index: number;
  sequence: number;
}

interface CollectedIssue extends IssuePosition {
  issue: ProcedureBookCheckIssue;
}

function comparePosition(a: IssuePosition, b: IssuePosition): number {
  return a.rank - b.rank || a.index - b.index || a.sequence - b.sequence;
}

/** 심각도 하나의 발견을 정의 순서로 한도까지만 담고 나머지는 세기만 하는 목록 */
class CollectedIssues {
  readonly items: CollectedIssue[] = [];
  /** 발견의 수. 담지 않은 것도 센다. */
  total = 0;

  /** 발견 하나를 센다. `create` 는 한도 안의 자리에 놓일 때만 부른다. */
  add(position: IssuePosition, create: () => ProcedureBookCheckIssue): void {
    this.total += 1;
    const place =
      this.items.findLastIndex((item) => comparePosition(item, position) < 0) +
      1;
    if (place >= MAX_DEFINITION_ERRORS) return;
    this.items.splice(place, 0, { ...position, issue: create() });
    if (this.items.length > MAX_DEFINITION_ERRORS) this.items.pop();
  }
}

type IssueParams = NonNullable<ProcedureBookCheckIssue['params']>;

function limitParams(params: IssueParams): IssueParams {
  return Object.fromEntries(
    Object.entries(params).map(([name, value]) => [
      name,
      typeof value === 'string'
        ? cutText(value, MAX_ERROR_VALUE_LENGTH)
        : value,
    ]),
  );
}

/**
 * 발견 하나의 글자 수를 한도에 맞춘다. 한도 안의 발견은 그대로이고 이미 자른 발견에 다시 적용해도 같다.
 * 근거: NERV `CLE-SOP-BOOK-UI-API` 「승인 검증 결과의 한도」.
 */
export function limitCheckIssue(
  issue: ProcedureBookCheckIssue,
): ProcedureBookCheckIssue {
  const limited = {
    ...issue,
    target: cutText(issue.target, MAX_ERROR_PATH_LENGTH),
    message: cutText(issue.message, MAX_CHECK_MESSAGE_LENGTH),
  };
  if (limited.target !== issue.target) limited.targetTruncated = true;
  if (issue.path !== undefined) {
    limited.path = cutText(issue.path, MAX_ERROR_PATH_LENGTH);
    if (limited.path !== issue.path) limited.pathTruncated = true;
  }
  if (issue.params !== undefined) limited.params = limitParams(issue.params);
  return limited;
}

/** 저장된 발견 목록을 내보낼 때 쓴다. 한도를 두기 전에 저장한 목록에는 한도가 적용돼 있지 않다. */
export function limitCheckIssues(
  issues: readonly ProcedureBookCheckIssue[],
): ProcedureBookCheckIssue[] {
  return withinErrorBytes(
    issues.slice(0, MAX_DEFINITION_ERRORS).map(limitCheckIssue),
  );
}

/** 문장 키에서 `:` 앞의 검사 코드 */
function codeOf(key: ProcedureBookCheckMessageKey): string {
  return key.split(':', 1)[0];
}

/** 문장 키에서 `:` 뒤의 `reason`. 문장이 하나인 코드에는 없다. */
function reasonOf(key: ProcedureBookCheckMessageKey): string | undefined {
  return key.split(':')[1];
}

/**
 * 검사 발견을 모은다. 결과는 대상이 정의 안에 놓인 순서(개념 체계의 클래스 · 인스턴스 · 관계 · 간선,
 * 절차, 계약, 안내 문서 순서와 각 목록 안 순번)로 늘어놓는다. 같은 대상의 발견은 낸 순서를 지킨다.
 * 정의 검사와 바인딩 검사가 각자의 코드 목록으로 쓴다.
 *
 * 심각도마다 그 순서의 앞에서부터 결과에 실릴 수 있는 만큼만 만들어 담고 나머지는 세기만 한다.
 *
 * 발견은 문장 키(`<코드>` 또는 `<코드>:<reason>`)와 끼울 값으로 낸다. 문장이 쓰는 값이 빠지면 컴파일되지 않는다.
 */
export class CheckIssueCollector<
  ErrorCode extends string,
  WarningCode extends string,
> {
  /** 심각도별로 모은 발견. {@link summarizeProcedureBookCheck} 가 읽는다. */
  readonly collected: Readonly<
    Record<ProcedureBookCheckSeverity, CollectedIssues>
  > = { error: new CollectedIssues(), warning: new CollectedIssues() };
  private sequence = 0;

  error<Key extends CheckMessageKeyOf<ErrorCode>>(
    key: Key,
    at: CheckIssueTarget,
    params: CheckMessageParams<Key>,
    path?: string,
  ): void {
    this.add('error', codeOf(key), at, key, params, path);
  }

  warning<Key extends CheckMessageKeyOf<WarningCode>>(
    key: Key,
    at: CheckIssueTarget,
    params: CheckMessageParams<Key>,
    path?: string,
  ): void {
    this.add('warning', codeOf(key), at, key, params, path);
  }

  /** 문장 키와 다른 코드로 내는 발견(조건식 검사)도 이 함수로 모은다. */
  protected add<Key extends ProcedureBookCheckMessageKey>(
    severity: ProcedureBookCheckSeverity,
    code: string,
    at: CheckIssueTarget,
    key: Key,
    values: CheckMessageParams<Key>,
    path: string | undefined,
  ): void {
    this.sequence += 1;
    this.collected[severity].add(
      { rank: KIND_RANK[at.kind], index: at.index, sequence: this.sequence },
      () => {
        const reason = reasonOf(key);
        // 문장에도 자른 값을 끼운다.
        const limited = limitParams(values) as CheckMessageParams<Key>;
        const params = {
          ...(reason === undefined ? {} : { reason }),
          ...limited,
        };
        return limitCheckIssue({
          severity,
          code,
          kind: at.kind,
          target: typeof at.target === 'function' ? at.target() : at.target,
          ...(path === undefined ? {} : { path }),
          message: formatCheckMessage(key, limited),
          ...(Object.keys(params).length === 0 ? {} : { params }),
        });
      },
    );
  }
}

/** 정의 검사 발견을 모은다. */
export class DefinitionIssueCollector extends CheckIssueCollector<
  Exclude<DefinitionCheckErrorCode, ConditionSyntaxCheckCode>,
  DefinitionCheckWarningCode
> {
  /** 조건식 문법 문제. 어느 조건식인지는 코드가, 무엇이 틀렸는지는 `params.reason` 이 알린다. */
  conditionError(
    code: ConditionSyntaxCheckCode,
    at: CheckIssueTarget,
    problem: ProcedureBookConditionProblem,
    path: string,
  ): void {
    this.add(
      'error',
      code,
      at,
      `condition-syntax:${problem.reason}`,
      problem.params,
      path,
    );
  }
}

/**
 * 모은 발견을 결과 형식으로 묶는다. 수집기를 여럿 주면 준 순서대로 이어 붙인다(정의 검사 다음 바인딩 검사).
 *
 * 건수({@link MAX_DEFINITION_ERRORS})와 전체 크기({@link withinErrorBytes}) 한도까지 담을 발견은 오류를 먼저, 그다음
 * 경고를 앞에서부터 고른다. 고른 발견끼리는 이어 붙인 순서를 지킨다.
 * 잘린 부분 결과를 다시 합치지 않게 수집기를 그대로 받는다.
 */
export function summarizeProcedureBookCheck(
  ...parts: readonly Pick<CheckIssueCollector<string, string>, 'collected'>[]
): ProcedureBookCheckResult {
  const totalOf = (severity: ProcedureBookCheckSeverity) =>
    parts.reduce((sum, part) => sum + part.collected[severity].total, 0);
  const issuesOf = (severity: ProcedureBookCheckSeverity) =>
    parts.flatMap((part) =>
      part.collected[severity].items.map((item) => item.issue),
    );
  const kept = new Set(
    withinErrorBytes(
      [...issuesOf('error'), ...issuesOf('warning')].slice(
        0,
        MAX_DEFINITION_ERRORS,
      ),
    ),
  );
  const errorCount = totalOf('error');
  return {
    ok: errorCount === 0,
    errorCount,
    warningCount: totalOf('warning'),
    issues: parts.flatMap(({ collected }) =>
      [...collected.error.items, ...collected.warning.items]
        .filter((item) => kept.has(item.issue))
        .sort(comparePosition)
        .map((item) => item.issue),
    ),
  };
}
