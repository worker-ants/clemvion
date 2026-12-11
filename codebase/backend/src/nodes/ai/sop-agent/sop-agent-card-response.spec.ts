import { checkSopCardResponse } from './sop-agent-card-response';

describe('checkSopCardResponse (CLE-NODE-SOP-EXEC 「응답」)', () => {
  const base = { caseId: 'case-1', actionId: 'act-1', version: 3 };

  it.each(['confirm', 'cancel', 'modify'] as const)(
    '%s 응답을 받는다',
    (decision) => {
      expect(checkSopCardResponse({ ...base, decision })).toEqual({
        ok: true,
        value: { ...base, decision },
      });
    },
  );

  it('modify 응답만 changes 를 싣는다', () => {
    expect(
      checkSopCardResponse({
        ...base,
        decision: 'modify',
        changes: { qty: 2 },
      }),
    ).toEqual({
      ok: true,
      value: { ...base, decision: 'modify', changes: { qty: 2 } },
    });
    expect(
      checkSopCardResponse({
        ...base,
        decision: 'confirm',
        changes: { qty: 2 },
      }),
    ).toEqual({ ok: true, value: { ...base, decision: 'confirm' } });
  });

  it('지금 카드와 키가 다른 응답도 형식이 맞으면 받는다', () => {
    expect(
      checkSopCardResponse({
        decision: 'cancel',
        caseId: 'other',
        actionId: 'old',
        version: 1,
      }).ok,
    ).toBe(true);
  });

  it.each([
    ['객체가 아님', 'x', 'decision'],
    ['배열', [], 'decision'],
    ['null', null, 'decision'],
    ['decision 없음', { ...base }, 'decision'],
    ['decision 이 목록 밖', { ...base, decision: 'approve' }, 'decision'],
    [
      'caseId 없음',
      { decision: 'confirm', actionId: 'a', version: 1 },
      'caseId',
    ],
    ['caseId 가 숫자', { ...base, decision: 'confirm', caseId: 1 }, 'caseId'],
    [
      'actionId 없음',
      { decision: 'confirm', caseId: 'c', version: 1 },
      'actionId',
    ],
    [
      'version 없음',
      { decision: 'confirm', caseId: 'c', actionId: 'a' },
      'version',
    ],
    [
      'version 이 문자열',
      { ...base, decision: 'confirm', version: '3' },
      'version',
    ],
    [
      'version 이 정수가 아님',
      { ...base, decision: 'confirm', version: 1.5 },
      'version',
    ],
    [
      'changes 가 배열',
      { ...base, decision: 'modify', changes: [] },
      'changes',
    ],
    [
      'changes 가 null',
      { ...base, decision: 'modify', changes: null },
      'changes',
    ],
    [
      'changes 가 문자열',
      { ...base, decision: 'confirm', changes: 'x' },
      'changes',
    ],
  ])('형식이 틀리면 걸린 키를 돌려준다: %s', (_name, formData, field) => {
    const checked = checkSopCardResponse(formData);
    expect(checked.ok).toBe(false);
    expect(checked).toMatchObject({ field, message: expect.any(String) });
  });
});
