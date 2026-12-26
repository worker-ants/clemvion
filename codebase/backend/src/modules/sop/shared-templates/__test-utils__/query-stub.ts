import type { EntityManager } from 'typeorm';

type Handler = (params: unknown[]) => unknown;

/** 부른 쿼리 하나. `sql` 은 줄바꿈과 겹친 공백을 한 칸으로 줄인 문장이다. */
export interface RecordedQuery {
  sql: string;
  params: unknown[];
}

/**
 * `manager.query` 대역. 문장에 들어 있는 조각으로 돌려줄 값을 고른다. 위에서부터 먼저 맞는 조각을 쓰고 맞는 조각이 없으면
 * 던진다. 부른 순서는 `calls` 에 남는다.
 */
export function queryStub(handlers: ReadonlyArray<[string, Handler]>): {
  manager: Pick<EntityManager, 'query'>;
  calls: RecordedQuery[];
} {
  const calls: RecordedQuery[] = [];
  const query = (text: string, params: unknown[] = []): Promise<unknown> => {
    const sql = text.replace(/\s+/g, ' ').trim();
    calls.push({ sql, params });
    const found = handlers.find(([fragment]) => sql.includes(fragment));
    if (!found) return Promise.reject(new Error(`unexpected query: ${sql}`));
    return Promise.resolve(found[1](params));
  };
  return { manager: { query } as Pick<EntityManager, 'query'>, calls };
}

/** 던진 예외의 HTTP 상태와 응답 본문 */
export async function rejectionOf(
  work: Promise<unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    await work;
  } catch (err) {
    const http = err as {
      getStatus?: () => number;
      getResponse?: () => Record<string, unknown>;
    };
    if (!http.getStatus || !http.getResponse) throw err;
    return { status: http.getStatus(), body: http.getResponse() };
  }
  throw new Error('expected a rejection');
}
