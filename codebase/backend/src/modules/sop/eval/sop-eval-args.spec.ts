import { parseSopEvalArgs, SopEvalArgsError } from './sop-eval-args';

const WS = '11111111-1111-4111-8111-111111111111';
const JUDGE = '22222222-2222-4222-8222-222222222222';
const COMPOSE = '33333333-3333-4333-8333-333333333333';
const model = ['--workspace-id', WS, '--judge-config-id', JUDGE];
const base = ['--record', ...model];
const live = ['--live', ...model];

describe('eval:sop 인자', () => {
  it('기록 인자를 읽고 기본값을 채운다', () => {
    expect(parseSopEvalArgs(['--', ...base])).toEqual({
      mode: 'record',
      scenarios: 'golden',
      only: null,
      workspaceId: WS,
      judgeConfigId: JUDGE,
      composeConfigId: null,
    });
  });

  it('--flag=value 형식과 --only 목록을 받는다', () => {
    expect(
      parseSopEvalArgs([
        ...base,
        `--compose-config-id=${COMPOSE}`,
        '--scenarios=template',
        '--only',
        'a, b,a',
      ]),
    ).toMatchObject({
      scenarios: 'template',
      only: ['a', 'b'],
      composeConfigId: COMPOSE,
    });
  });

  it('실제 모델 평가 인자를 읽고 템플릿 묶음 · 3회 · 95% 를 기본으로 둔다', () => {
    expect(parseSopEvalArgs(['--', ...live])).toEqual({
      mode: 'live',
      scenarios: 'template',
      repeat: 3,
      passRate: 0.95,
      workspaceId: WS,
      judgeConfigId: JUDGE,
      composeConfigId: null,
    });
  });

  it('실제 모델 평가는 반복 수 · 통과율 기준 · 골든셋 묶음을 받는다', () => {
    expect(
      parseSopEvalArgs([
        ...live,
        '--scenarios',
        'golden',
        '--repeat=5',
        '--pass-rate',
        '0.9',
        '--compose-config-id',
        COMPOSE,
      ]),
    ).toEqual({
      mode: 'live',
      scenarios: 'golden',
      repeat: 5,
      passRate: 0.9,
      workspaceId: WS,
      judgeConfigId: JUDGE,
      composeConfigId: COMPOSE,
    });
  });

  it.each(['0', '1', '.5', '0.95', '1.0'])(
    '--pass-rate %s 는 받는다',
    (value) => {
      expect(parseSopEvalArgs([...live, '--pass-rate', value])).toMatchObject({
        passRate: Number(value),
      });
    },
  );

  it.each([
    [model, '--record 나 --live 가 없다'],
    [[...base, '--live'], '--record 와 --live 는 함께 쓰지 않는다'],
    [[...base, '--repeat', '3'], '--repeat 는 --record 에서 쓰지 않는다'],
    [
      [...base, '--pass-rate', '0.9'],
      '--pass-rate 는 --record 에서 쓰지 않는다',
    ],
    [[...live, '--only', 'a'], '--only 는 --live 에서 쓰지 않는다'],
    [['--live', '--workspace-id', WS], '--judge-config-id 가 없다'],
    [[...live, '--scenarios', 'other'], '--live 의 --scenarios 는'],
    [[...live, '--scenarios', 'constructor'], '--live 의 --scenarios 는'],
    [[...live, '--scenarios', 'toString'], '--live 의 --scenarios 는'],
    [[...live, '--scenarios=__proto__'], '--live 의 --scenarios 는'],
    [[...live, '--repeat', '0'], '--repeat 는 1 이상의 정수다'],
    [[...live, '--repeat', '2.5'], '--repeat 는 1 이상의 정수다'],
    [[...live, '--repeat', '-1'], '--repeat 는 1 이상의 정수다'],
    [[...live, '--pass-rate', '95'], '--pass-rate 는 0 이상 1 이하의 소수다'],
    [[...live, '--pass-rate', '1.5'], '--pass-rate 는 0 이상 1 이하의 소수다'],
    [[...live, '--pass-rate', 'abc'], '--pass-rate 는 0 이상 1 이하의 소수다'],
    [['--record', '--judge-config-id', JUDGE], '--workspace-id 가 없다'],
    [['--record', '--workspace-id', WS], '--judge-config-id 가 없다'],
    [[...base, '--lve'], '모르는 인자: --lve'],
    [[...base, '--only'], '--only 에 값이 없다'],
    [[...base, '--only', '--scenarios', 'x'], '--only 에 값이 없다'],
    [[...base, '--only', 'a,,b'], '빈 시나리오 id'],
    [
      ['--record', '--workspace-id', 'ws-1', '--judge-config-id', JUDGE],
      '--workspace-id 는 UUID 다',
    ],
    [[...base, '--workspace-id', WS], '--workspace-id 를 두 번 줬다'],
  ])('%j 는 막는다', (argv, message) => {
    expect(() => parseSopEvalArgs(argv)).toThrow(SopEvalArgsError);
    expect(() => parseSopEvalArgs(argv)).toThrow(message);
  });
});
