import { parseSopEvalArgs, SopEvalArgsError } from './sop-eval-args';

const WS = '11111111-1111-4111-8111-111111111111';
const JUDGE = '22222222-2222-4222-8222-222222222222';
const COMPOSE = '33333333-3333-4333-8333-333333333333';
const base = ['--record', '--workspace-id', WS, '--judge-config-id', JUDGE];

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

  it.each([
    [['--workspace-id', WS, '--judge-config-id', JUDGE], '--record 가 없다'],
    [['--record', '--judge-config-id', JUDGE], '--workspace-id 가 없다'],
    [['--record', '--workspace-id', WS], '--judge-config-id 가 없다'],
    [[...base, '--live'], '모르는 인자: --live'],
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
