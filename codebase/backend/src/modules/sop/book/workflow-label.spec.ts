import { chosenWorkflowId } from './workflow-label';

describe('chosenWorkflowId', () => {
  const ID = '11111111-1111-4111-8111-111111111111';

  it('이름표에 고른 UUID 를 돌려준다', () => {
    expect(chosenWorkflowId({ '교환 접수': ID }, '교환 접수')).toBe(ID);
  });

  it.each([
    ['맵이 없다', undefined],
    ['맵이 null 이다', null],
    ['이름표를 고르지 않았다', {}],
    ['빈 값이다', { '교환 접수': '' }],
    ['UUID 모양이 아니다', { '교환 접수': 'not-a-uuid' }],
    ['문자열이 아니다', { '교환 접수': 1 }],
  ])('%s 이면 고르지 않은 것으로 본다', (_label, workflows) => {
    expect(chosenWorkflowId(workflows, '교환 접수')).toBeUndefined();
  });

  it('물려받은 속성을 고른 값으로 읽지 않는다', () => {
    const inherited = Object.create({ constructor: ID }) as Record<
      string,
      unknown
    >;
    expect(chosenWorkflowId(inherited, 'constructor')).toBeUndefined();
  });
});
