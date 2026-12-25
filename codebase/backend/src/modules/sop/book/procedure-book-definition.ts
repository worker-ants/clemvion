import {
  type DefinitionIssue,
  type DefinitionPath,
  issuesFromZod,
  pathFields,
  type ProcedureBookDefinitionErrorList,
  toErrorList,
} from './procedure-book-errors';
import { LimitedErrors } from './procedure-book-error-limits';
import { definitionErrorText } from './procedure-book-definition-messages';
import {
  PROCEDURE_BOOK_FORMAT_VERSION,
  type ProcedureBookDefinition,
  procedureBookDefinitionSchema,
} from './procedure-book-definition.schema';

/**
 * 중첩 한도. 정의 형식의 고정 구조는 10단계 안쪽이다. 조건식 · 기본값 · 응답 예시 · 바인딩 입력 같은 JSON 값만
 * 더 깊어질 수 있고, 그것도 이 한도면 넉넉하다. 깊이 공격으로 재귀가 스택을 넘기지 않게 막는다.
 */
const MAX_NESTING_DEPTH = 100;

/**
 * 값 개수 한도. 1MB 요청 본문의 JSON 은 값이 50만 개를 넘지 못한다. YAML 별칭은 같은 값을 여러 자리에서 가리키므로
 * 펼친 개수가 파일 크기보다 훨씬 클 수 있다. 검사가 펼친 값을 모두 도는 동안 메모리와 시간을 다 쓰지 않게 막는다.
 */
const MAX_VALUE_COUNT = 1_000_000;

/** 정의 안 어디에도 둘 수 없는 키. 일반 객체에 대입하면 프로토타입이 바뀌고 zod 레코드는 말없이 버린다. */
const FORBIDDEN_KEY = '__proto__';

export type DefinitionStructureResult =
  | { ok: true; definition: ProcedureBookDefinition }
  | {
      ok: false;
      issues: LimitedErrors<DefinitionIssue>;
      /** 검사를 끝까지 했는가 */
      exact: boolean;
    };

export type NormalizeProcedureBookResult =
  | { ok: true; definition: ProcedureBookDefinition }
  | ({ ok: false } & ProcedureBookDefinitionErrorList);

/**
 * zod 에 넘기기 전에 값의 모양을 본다. 순환 참조(YAML 별칭이 자기 조상을 가리킬 때), 지나친 중첩,
 * 지나치게 많은 값, `__proto__` 키를 찾는다. 하나라도 있으면 구조 검사를 돌리지 않는다. 에러가 한도를 넘으면 멈춘다.
 */
function precheck(input: unknown): {
  issues: LimitedErrors<DefinitionIssue>;
  /** 값을 끝까지 돌았는가 */
  exact: boolean;
} {
  const issues = new LimitedErrors<DefinitionIssue>();
  const ancestors = new Set<object>();
  let valueCount = 0;
  let tooMany = false;
  // 경로 배열은 값마다 새로 만들지 않고 하나를 공유한다. 이슈를 낼 때만 복사한다.
  const stack: (string | number)[] = [];
  const here = (): DefinitionPath => [...stack];

  const walk = (value: unknown, depth: number): void => {
    if (tooMany || issues.isOver) return;
    valueCount += 1;
    if (valueCount > MAX_VALUE_COUNT) {
      // 한도를 넘긴 자리를 알린다. YAML 이면 그 자리를 따라가 펼침이 시작된 별칭 근처를 짚는다.
      tooMany = true;
      issues.add(() => ({
        path: here(),
        text: definitionErrorText('too-many-values', {
          max: MAX_VALUE_COUNT.toLocaleString('en-US'),
        }),
      }));
      return;
    }
    if (value === null || typeof value !== 'object') return;
    if (ancestors.has(value)) {
      issues.add(() => ({
        path: here(),
        text: definitionErrorText('self-reference'),
      }));
      return;
    }
    if (depth > MAX_NESTING_DEPTH) {
      issues.add(() => ({
        path: here(),
        text: definitionErrorText('too-deep', { max: MAX_NESTING_DEPTH }),
      }));
      return;
    }
    ancestors.add(value);
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        stack.push(index);
        walk(item, depth + 1);
        stack.pop();
      });
    } else {
      for (const [key, child] of Object.entries(value)) {
        if (key === FORBIDDEN_KEY) {
          issues.add(() => ({
            path: [...here(), key],
            text: definitionErrorText('forbidden-key', { key: FORBIDDEN_KEY }),
            atKey: true,
          }));
          continue;
        }
        stack.push(key);
        walk(child, depth + 1);
        stack.pop();
      }
    }
    ancestors.delete(value);
  };

  walk(input, 0);
  return { issues, exact: !tooMany && !issues.isOver };
}

/**
 * 정의의 구조를 보고 정규형을 만든다. 에러는 경로 조각 배열로 돌려준다.
 * YAML 가져오기가 이 결과의 경로로 파일 위치를 찾는다.
 */
export function checkDefinitionStructure(
  input: unknown,
): DefinitionStructureResult {
  const before = precheck(input);
  if (before.issues.total > 0) return { ok: false, ...before };
  const parsed = procedureBookDefinitionSchema.safeParse(input);
  if (!parsed.success) {
    const issues = issuesFromZod(parsed.error.issues, input);
    return { ok: false, issues, exact: true };
  }
  return { ok: true, definition: parsed.data };
}

/**
 * JSON 으로 받은 정의를 검사하고 정규형으로 만든다. 초안 저장 · 만들기 요청의 `definition` 이 이 경로를 탄다.
 *
 * - 구조가 틀리면 `errors` 를 돌려준다. 호출자는 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 의 `details.errors` 로 싣는다.
 *   JSON 에는 파일과 줄이 없어서 `path` 와 설명(`code` · `message` · `params`)만 있다.
 * - `errors` 는 한도까지만 싣고 찾은 수는 `totalErrors` 로 준다.
 * - 정규형은 다시 넣어도 그대로 나온다.
 */
export function normalizeProcedureBookDefinition(
  input: unknown,
): NormalizeProcedureBookResult {
  const result = checkDefinitionStructure(input);
  if (!result.ok) {
    const { issues, exact } = result;
    const errors = issues.items.map((issue) => ({
      ...pathFields(issue.path),
      ...issue.text,
    }));
    return { ok: false, ...toErrorList(issues, errors, exact) };
  }
  return { ok: true, definition: result.definition };
}

/**
 * 만들기가 쓰는 빈 정의의 정규형(`{ formatVersion: 1 }` 을 정규화한 값). 정의 형식이 바뀌면 이 값도 따라 바뀌므로
 * 서비스와 테스트가 손으로 따로 만들지 않고 이 함수를 쓴다.
 */
export function createEmptyProcedureBookDefinition(): ProcedureBookDefinition {
  const result = normalizeProcedureBookDefinition({
    formatVersion: PROCEDURE_BOOK_FORMAT_VERSION,
  });
  if (!result.ok) {
    // 빈 정의는 늘 정규화된다. 여기 오면 정의 형식이 바뀐 것이다.
    throw new Error('empty procedure book definition failed to normalize');
  }
  return result.definition;
}
