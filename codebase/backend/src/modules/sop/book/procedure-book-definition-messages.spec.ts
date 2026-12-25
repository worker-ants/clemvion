import { EXPECTED_DEFINITION_ERRORS } from './__test-utils__/definition-message-expected';
import { definitionMessageScenarios } from './__test-utils__/definition-message-scenarios';
import {
  definitionErrorText,
  PROCEDURE_BOOK_DEFINITION_MESSAGES,
  PROCEDURE_BOOK_TYPE_NAMES,
} from './procedure-book-definition-messages';

/** 정의 형식 에러의 영문 표. 근거: NERV `CLE-SOP-BOOK-UI-API` 「정의 형식 에러 항목」. */

const MESSAGES: Readonly<Record<string, string>> =
  PROCEDURE_BOOK_DEFINITION_MESSAGES;

const placeholders = (template: string): string[] =>
  [
    ...new Set([...template.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1])),
  ].sort();

describe('정의 형식 에러 영문 표', () => {
  it('문장에 한글이 없다', () => {
    const korean = Object.entries(MESSAGES).filter(([, template]) =>
      /[ㄱ-ㆎ가-힣]/.test(template),
    );
    expect(korean).toEqual([]);
  });

  it('코드는 kebab-case 다', () => {
    for (const code of Object.keys(MESSAGES)) {
      expect(code).toMatch(/^[a-z]+(-[a-z]+)*$/);
    }
  });

  it('끼운 값 안의 자리 표시와 $ 는 그대로 둔다', () => {
    expect(
      definitionErrorText('duplicate-top-level-key', {
        key: '{{file}} $& $1',
        file: 'a.yaml',
      }),
    ).toEqual({
      code: 'duplicate-top-level-key',
      message: "The top-level key '{{file}} $& $1' is also in 'a.yaml'.",
      params: { key: '{{file}} $& $1', file: 'a.yaml' },
    });
  });
});

describe('정의 형식 검사가 내는 문장', () => {
  const errors = definitionMessageScenarios();

  it('표의 문장이 모두 실제 검사에서 나온다', () => {
    expect([...new Set(errors.map((error) => error.code))].sort()).toEqual(
      Object.keys(MESSAGES).sort(),
    );
  });

  // 아래 시험들은 에러가 고른 코드를 기준으로 보므로 코드나 끼울 값이 뒤바뀌어도 통과한다. 그것은 이 시험이 잡는다.
  it('에러마다 위치와 고르는 문장과 끼우는 값이 기대표와 같다', () => {
    expect(errors.map(({ message: _message, ...rest }) => rest)).toEqual(
      EXPECTED_DEFINITION_ERRORS,
    );
  });

  it('params 에는 문장이 쓰는 값만 있다', () => {
    const mismatched = errors.flatMap(({ code, params }) => {
      const given = Object.keys(params ?? {}).sort();
      const wanted = placeholders(MESSAGES[code]);
      return JSON.stringify(given) === JSON.stringify(wanted)
        ? []
        : [{ code, given, wanted }];
    });
    expect(mismatched).toEqual([]);
  });

  it('message 는 틀에 params 를 끼운 영문이다', () => {
    for (const { code, message, params } of errors) {
      expect(message).toBe(
        MESSAGES[code].replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
          String(params?.[name]),
        ),
      );
    }
  });

  it('종류 이름 목록이 실제 검사에서 나오는 이름과 같다', () => {
    const names = errors.flatMap(({ params }) =>
      [params?.expected, params?.received].flatMap((types) =>
        typeof types === 'string' ? types.split(', ') : [],
      ),
    );
    expect([...new Set(names)].sort()).toEqual(
      [...PROCEDURE_BOOK_TYPE_NAMES].sort(),
    );
  });

  it('끼울 값이 없는 문장은 params 를 싣지 않는다', () => {
    const plain = errors.find((error) => error.code === 'missing-required');
    expect(plain).toBeDefined();
    expect(plain).not.toHaveProperty('params');
  });

  it('스레드 사이로 넘기고 JSON 으로 보내도 값이 그대로다', () => {
    expect(structuredClone(errors)).toEqual(errors);
    expect(JSON.parse(JSON.stringify(errors))).toEqual(errors);
  });
});
