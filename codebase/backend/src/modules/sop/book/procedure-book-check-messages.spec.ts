import { EXPECTED_CHECK_ISSUES } from './__test-utils__/check-message-expected';
import { checkMessageScenarios } from './__test-utils__/check-message-scenarios';
import {
  PROCEDURE_BOOK_BINDING_CHECK_ERRORS,
  PROCEDURE_BOOK_BINDING_CHECK_WARNINGS,
} from './procedure-book-check-bindings';
import {
  PROCEDURE_BOOK_CONDITION_SYNTAX_CODES,
  PROCEDURE_BOOK_DEFINITION_CHECK_ERRORS,
  PROCEDURE_BOOK_DEFINITION_CHECK_WARNINGS,
  type ProcedureBookCheckIssue,
} from './procedure-book-check-issues';
import {
  formatCheckMessage,
  PROCEDURE_BOOK_CHECK_MESSAGES,
} from './procedure-book-check-messages';

/** 승인 검증 설명의 영문 표. 근거: NERV `CLE-SOP-BOOK-CHECK` 「결과 형식」. */

const MESSAGES: Readonly<Record<string, string>> =
  PROCEDURE_BOOK_CHECK_MESSAGES;
const CHECK_CODES: readonly string[] = [
  ...PROCEDURE_BOOK_DEFINITION_CHECK_ERRORS,
  ...PROCEDURE_BOOK_DEFINITION_CHECK_WARNINGS,
  ...PROCEDURE_BOOK_BINDING_CHECK_ERRORS,
  ...PROCEDURE_BOOK_BINDING_CHECK_WARNINGS,
];
const CONDITION_CODES: readonly string[] =
  PROCEDURE_BOOK_CONDITION_SYNTAX_CODES;
const CONDITION_HEAD = 'condition-syntax';

/** 문장 키에서 `:` 앞의 검사 코드(조건식 문장은 공용 머리) */
const headOf = (key: string): string => key.split(':')[0];
const placeholders = (template: string): string[] =>
  [
    ...new Set([...template.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1])),
  ].sort();

/** 이슈 하나가 쓴 문장의 키. 화면이 한국어 문장을 찾을 때와 같은 규칙이다. */
function keyOf(issue: ProcedureBookCheckIssue): string {
  const reason = issue.params?.reason;
  const head = CONDITION_CODES.includes(issue.code)
    ? CONDITION_HEAD
    : issue.code;
  return reason === undefined ? head : `${head}:${reason}`;
}

describe('승인 검증 영문 표', () => {
  it('모든 검사 코드에 문장이 있고 표에는 검사 코드의 문장만 있다', () => {
    const heads = new Set(Object.keys(MESSAGES).map(headOf));
    const expected = CHECK_CODES.filter(
      (code) => !CONDITION_CODES.includes(code),
    );
    expect([...heads].sort()).toEqual([...expected, CONDITION_HEAD].sort());
  });

  it('조건식 문장의 공용 머리는 검사 코드와 겹치지 않고 조건식 코드는 모두 검사 코드다', () => {
    expect(CHECK_CODES).not.toContain(CONDITION_HEAD);
    expect(CONDITION_CODES).toHaveLength(4);
    expect(CHECK_CODES).toEqual(expect.arrayContaining([...CONDITION_CODES]));
  });

  it('문장이 하나인 코드에는 reason 을 붙이지 않고 여럿이면 모두 붙인다', () => {
    const byHead = new Map<string, string[]>();
    for (const key of Object.keys(MESSAGES)) {
      byHead.set(headOf(key), [...(byHead.get(headOf(key)) ?? []), key]);
    }
    for (const [head, keys] of byHead) {
      expect({ head, plain: keys.includes(head) }).toEqual({
        head,
        plain: keys.length === 1,
      });
    }
  });

  it('문장에 한글과 reason 자리가 없다', () => {
    for (const [key, template] of Object.entries(MESSAGES)) {
      expect({ key, korean: /[ㄱ-ㆎ가-힣]/.test(template) }).toEqual({
        key,
        korean: false,
      });
      expect(placeholders(template)).not.toContain('reason');
    }
  });

  it('끼운 값 안의 자리 표시와 $ 는 그대로 둔다', () => {
    expect(
      formatCheckMessage('binding-field-kind-mismatch:array', {
        field: '{{field}} $& $1',
      }),
    ).toBe('{{field}} $& $1 is an array input, so write a JSON array.');
  });
});

describe('승인 검증이 내는 문장', () => {
  const issues = checkMessageScenarios();

  it('표의 문장이 모두 실제 검사에서 나온다', () => {
    expect([...new Set(issues.map(keyOf))].sort()).toEqual(
      Object.keys(MESSAGES).sort(),
    );
  });

  // 위아래 시험은 발견이 고른 문장 키를 기준으로 보므로 두 갈래의 `reason` 이나 끼울 값이 뒤바뀌어도 통과한다.
  it('발견마다 고르는 문장과 끼우는 값이 기대표와 같다', () => {
    expect(
      issues.map(({ code, kind, target, path, params }) => ({
        code,
        kind,
        target,
        path,
        params,
      })),
    ).toEqual(EXPECTED_CHECK_ISSUES);
  });

  it('params 에는 문장이 쓰는 값과 reason 만 있다', () => {
    const mismatched = issues.flatMap((issue) => {
      const template = MESSAGES[keyOf(issue)];
      const given = Object.keys(issue.params ?? {})
        .filter((name) => name !== 'reason')
        .sort();
      const wanted = template === undefined ? null : placeholders(template);
      return JSON.stringify(given) === JSON.stringify(wanted)
        ? []
        : [{ key: keyOf(issue), given, wanted }];
    });
    expect(mismatched).toEqual([]);
  });

  it('message 는 틀에 params 를 끼운 영문이다', () => {
    for (const issue of issues) {
      const template = MESSAGES[keyOf(issue)];
      const rendered = template?.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
        String(issue.params?.[name]),
      );
      expect(issue.message).toBe(rendered);
    }
  });

  it('끼울 값이 없는 문장은 params 를 싣지 않는다', () => {
    const plain = issues.find((issue) => issue.code === 'missing-roles');
    expect(plain).toBeDefined();
    expect(plain).not.toHaveProperty('params');
  });

  it('조건식 코드 넷이 모두 공용 문장을 쓴다', () => {
    const used = new Set(
      issues
        .filter((issue) => keyOf(issue).startsWith(`${CONDITION_HEAD}:`))
        .map((issue) => issue.code),
    );
    expect([...used].sort()).toEqual([...CONDITION_CODES].sort());
  });
});
