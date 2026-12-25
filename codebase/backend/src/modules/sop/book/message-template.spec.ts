import { fillTemplate } from './message-template';

describe('fillTemplate', () => {
  it('자리마다 값을 끼운다. 같은 이름은 모두 바꾸고 수는 글자로 적는다', () => {
    expect(
      fillTemplate('{{name}} takes {{max}}: {{name}}', { name: 'a', max: 3 }),
    ).toBe('a takes 3: a');
  });

  it('끼운 값 안의 `$&` 와 `{{…}}` 는 다시 풀지 않는다', () => {
    expect(
      fillTemplate('{{first}} {{second}}', {
        first: '$& {{second}}',
        second: 'b',
      }),
    ).toBe('$& {{second}} b');
  });
});
