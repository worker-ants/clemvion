import { listAuthoringRunRows } from './sop-authoring-run.query';

const scope = { workspaceId: 'ws-1', bookId: 'book-1' };

it('목록에는 완료한 최근 5개와 마지막 실패 · 취소 하나, 끝나지 않은 것만 싣는다 (REQ-SOPAUTHOR-015)', async () => {
  const statuses = [
    ['new', 'queued'],
    ['run', 'running'],
    ['a', 'cancelled'],
    ['1', 'completed'],
    ['b', 'failed'],
    ['2', 'completed'],
    ['3', 'completed'],
    ['4', 'completed'],
    ['5', 'completed'],
    ['6', 'completed'],
  ];
  const query = jest
    .fn()
    .mockResolvedValue(statuses.map(([id, status]) => ({ id, status })));

  const rows = await listAuthoringRunRows({ query }, scope);

  expect(rows.map(({ id }) => id)).toEqual([
    'new',
    'run',
    'a',
    '1',
    '2',
    '3',
    '4',
    '5',
  ]);
  expect(query).toHaveBeenCalledWith(expect.any(String), ['book-1', 'ws-1']);
});
