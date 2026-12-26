import type {
  EmailBinding,
  HttpBinding,
  McpBinding,
  ToolCheck,
  WebhookBinding,
  WorkflowBinding,
} from './procedure-book-check-binding-context';
import type { ProcedureBookCheckMessageKey } from './procedure-book-check-messages';
import type { ProcedureBookBinding } from './procedure-book-definition.schema';
import {
  type BindingResponsePath,
  collectBindingResponsePaths,
  findResponsePath,
} from './procedure-book-response-path';

/**
 * 바인딩이 읽는 응답 경로를 예시에서 찾는 검사. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」의 `binding-http-no-example` ·
 * `binding-path-not-in-example`. HTTP · 웹훅 · MCP · 워크플로우는 작성자가 적은 `responseExample` 을, 이메일은 정해진 결과 모양을 예시로 쓴다.
 */

type NotInExample = Extract<
  ProcedureBookCheckMessageKey,
  `binding-path-not-in-example:${string}`
>;

/** 예시에서 경로를 찾는 법과 못 찾았을 때의 문장 */
interface ExampleLookup {
  find: typeof findResponsePath;
  notFound: (base: BindingResponsePath['base']) => NotInExample;
}

const RESPONSE_EXAMPLE: ExampleLookup = {
  find: findResponsePath,
  notFound: (base) => `binding-path-not-in-example:${base}`,
};

/** 이메일 결과의 모양. 주소 목록은 길이를 미리 알 수 없다. 프런트엔드 사본은 `sop-connections.spec.ts` 가 대조한다. */
export const EMAIL_RESULT = { messageId: '', accepted: [''], rejected: [''] };
const EMAIL_NOT_FOUND = 'binding-path-not-in-example:email-result';

/** 이메일 바인딩의 경로를 정해진 결과 모양으로 본다. `accepted[3]` 처럼 목록 안을 가리킨 순번은 따지지 않는다. */
export function checkEmailResultPaths(
  t: ToolCheck,
  binding: EmailBinding,
): void {
  checkPathsInExample(t, binding, EMAIL_RESULT, {
    find: (root, path) =>
      findResponsePath(root, path.replace(/\[\d+\]/g, '[0]')),
    notFound: () => EMAIL_NOT_FOUND,
  });
}

/** 작성자가 적은 응답 예시로 경로를 본다. 예시가 없으면 `binding-http-no-example` 이다. */
export function checkResponseExample(
  t: ToolCheck,
  binding: HttpBinding | WebhookBinding | McpBinding | WorkflowBinding,
): void {
  const example = binding.responseExample;
  if (example === undefined) {
    t.issues.error(
      'binding-http-no-example',
      t.at,
      {},
      'binding.responseExample',
    );
    return;
  }
  checkPathsInExample(t, binding, example);
}

/**
 * 출력 · 행 · 소유자 경로가 응답 예시에 있는지 본다. 행이 있으면 행 필드와 소유자 경로는 예시 목록의 항목에서
 * 찾고, 항목 하나에라도 있으면 통과다. 목록을 찾지 못하면 항목 기준 경로는 보지 않는다. 키가 있고 값이 `null` 이어도
 * 있는 것으로 본다.
 */
function checkPathsInExample(
  t: ToolCheck,
  binding: ProcedureBookBinding,
  example: unknown,
  { find, notFound }: ExampleLookup = RESPONSE_EXAMPLE,
): void {
  // `collectBindingResponsePaths` 는 `list` 를 `item` 보다 앞에 둔다. 그래서 항목 기준 경로를 볼 때 목록을 이미 찾았다.
  let items: readonly unknown[] | undefined;
  for (const entry of collectBindingResponsePaths(binding)) {
    switch (entry.base) {
      case 'response':
        if (find(example, entry.path).found) continue;
        break;
      case 'list': {
        const list = find(example, entry.path);
        items =
          list.found && Array.isArray(list.value) ? list.value : undefined;
        if (items) continue;
        break;
      }
      case 'item':
        if (!items || items.some((item) => find(item, entry.path).found)) {
          continue;
        }
        break;
    }
    if (entry.base === 'list' && entry.path === '') {
      // 빈 행 경로는 응답 전체를 가리켜서 문장에 적을 경로가 없다.
      t.issues.error(
        'binding-path-not-in-example:body-not-list',
        t.at,
        {},
        entry.at,
      );
    } else {
      t.issues.error(
        notFound(entry.base),
        t.at,
        { path: entry.path },
        entry.at,
      );
    }
  }
}
