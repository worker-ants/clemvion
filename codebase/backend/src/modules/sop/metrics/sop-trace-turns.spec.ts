import { groupSopEventsByTurn } from './sop-trace-turns';

describe('groupSopEventsByTurn', () => {
  it('턴 번호마다 나누고 턴은 처음 나온 순서, 이벤트는 넣은 순서로 둔다', () => {
    const events = [
      { id: 1, turnIndex: 2 },
      { id: 2, turnIndex: 1 },
      { id: 3, turnIndex: 2 },
      { id: 4, turnIndex: 1 },
      { id: 5, turnIndex: 3 },
    ];

    expect(groupSopEventsByTurn(events)).toEqual([
      [
        { id: 1, turnIndex: 2 },
        { id: 3, turnIndex: 2 },
      ],
      [
        { id: 2, turnIndex: 1 },
        { id: 4, turnIndex: 1 },
      ],
      [{ id: 5, turnIndex: 3 }],
    ]);
  });

  it('이벤트가 없으면 턴도 없다', () => {
    expect(groupSopEventsByTurn([])).toEqual([]);
  });
});
