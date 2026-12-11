import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { QuerySopTraceDto } from './query-sop-trace.dto';

async function errorsOf(query: Record<string, unknown>): Promise<string[]> {
  const dto = plainToInstance(QuerySopTraceDto, query);
  const errors = await validate(dto);
  return errors.map((e) => e.property);
}

describe('QuerySopTraceDto (CLE-SOP-EVAL-TRACE 「조회 API」)', () => {
  it('빈 쿼리는 통과하고 limit 기본값은 500 이다', async () => {
    expect(await errorsOf({})).toEqual([]);
    expect(plainToInstance(QuerySopTraceDto, {}).limit).toBe(500);
  });

  it.each([
    [
      'nil UUID sessionId',
      { sessionId: '00000000-0000-0000-0000-000000000000' },
    ],
    [
      'v7 UUID nodeExecutionId',
      { nodeExecutionId: '01a262c2-41e2-71c9-b579-cb186a3347c6' },
    ],
    ['afterId 0', { afterId: '0' }],
    ['afterId 18자리', { afterId: '999999999999999999' }],
    ['limit 2000', { limit: '2000' }],
    ['limit 1', { limit: '1' }],
  ])('%s 는 통과한다', async (_label, query) => {
    expect(await errorsOf(query)).toEqual([]);
  });

  it.each([
    ['UUID 가 아닌 sessionId', { sessionId: 'session-1' }, 'sessionId'],
    [
      'UUID 가 아닌 nodeExecutionId',
      { nodeExecutionId: '1' },
      'nodeExecutionId',
    ],
    ['음수 afterId', { afterId: '-1' }, 'afterId'],
    ['숫자가 아닌 afterId', { afterId: 'abc' }, 'afterId'],
    ['19자리 afterId', { afterId: '9999999999999999999' }, 'afterId'],
    ['limit 0', { limit: '0' }, 'limit'],
    ['limit 2001', { limit: '2001' }, 'limit'],
    ['정수가 아닌 limit', { limit: '1.5' }, 'limit'],
  ])('%s 는 거부한다', async (_label, query, property) => {
    expect(await errorsOf(query)).toEqual([property]);
  });
});
