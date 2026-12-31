import {
  memoryCheckpointFields,
  restoreMemorySettings,
  restoreTurnLimits,
} from './multi-turn-settings';

/** 첫 턴부터 저장 · 복원까지는 `execution-engine.service.memory-resume.spec.ts` 가 실제 핸들러로 본다. */
describe('memoryCheckpointFields', () => {
  it('메모리를 쓰지 않는 상태에는 아무것도 싣지 않는다', () => {
    expect(
      memoryCheckpointFields({ memoryStrategy: 'manual', memoryKey: 'team-a' }),
    ).toEqual({});
    expect(memoryCheckpointFields({})).toEqual({});
  });

  it('롤링 요약에는 메모리 범위 키를 싣지 않는다', () => {
    expect(
      memoryCheckpointFields({
        memoryStrategy: 'summary_buffer',
        memoryKey: 'team-a',
      }),
    ).toEqual({});
  });

  it.each([
    ['문자열', 'team-a', 'team-a'],
    ['숫자', 1024, '1024'],
    ['없는 값', undefined, null],
    ['빈 문자열', '', null],
    ['객체', { id: 1 }, null],
  ])('%s 키는 메모리 범위 키로 바꿔 싣는다', (_label, memoryKey, expected) => {
    expect(
      memoryCheckpointFields({ memoryStrategy: 'persistent', memoryKey }),
    ).toEqual({ memoryScopeKey: expected });
    expect(
      memoryCheckpointFields({
        memoryStrategy: 'persistent',
        memoryConfig: { memoryKey },
      }),
    ).toEqual({ memoryScopeKey: expected });
  });

  it('추출 기준점은 번호만 싣고 옛 위치의 값도 읽는다', () => {
    expect(
      memoryCheckpointFields({
        memoryState: { lastExtractionTurnSeq: 4, other: 'x' },
      }),
    ).toEqual({ memoryState: { lastExtractionTurnSeq: 4 } });
    expect(memoryCheckpointFields({ lastExtractionTurnSeq: 3 })).toEqual({
      memoryState: { lastExtractionTurnSeq: 3 },
    });
  });
});

describe('restoreMemorySettings', () => {
  const persistent = { memoryStrategy: 'persistent', memoryKey: 'team-a' };

  it.each(['sop_agent', 'text_classifier', 'table'])(
    '메모리 설정이 없는 노드(%s)에는 아무것도 더하지 않는다',
    (nodeType) => {
      expect(
        restoreMemorySettings(
          nodeType,
          { memoryScopeKey: 'saved' },
          persistent,
          persistent,
        ),
      ).toEqual({});
    },
  );

  it('저장한 키가 설정의 고정 값보다 먼저다', () => {
    expect(
      restoreMemorySettings(
        'ai_agent',
        { memoryScopeKey: 'saved' },
        persistent,
        persistent,
      ),
    ).toMatchObject({ memoryStrategy: 'persistent', memoryKey: 'saved' });
  });

  it.each(['manual', 'summary_buffer'])(
    '대기하는 동안 전략을 %s 로 바꾸면 저장한 키를 쓰지 않는다',
    (memoryStrategy) => {
      const config = { memoryStrategy, memoryKey: 'team-a' };
      expect(
        restoreMemorySettings(
          'ai_agent',
          { memoryScopeKey: 'saved' },
          config,
          config,
        ),
      ).toMatchObject(config);
    },
  );

  it('저장한 키가 없고 설정이 숫자이면 그 숫자를 쓴다', () => {
    const config = { memoryStrategy: 'persistent', memoryKey: 1024 };
    expect(restoreMemorySettings('ai_agent', {}, config, config)).toMatchObject(
      config,
    );
  });

  it('저장한 키가 null 이면 설정의 표현식을 다시 평가한 값을 쓰지 않는다', () => {
    const restored = restoreMemorySettings(
      'information_extractor',
      { memoryScopeKey: null },
      { memoryStrategy: 'persistent', memoryKey: 'c-{{ $input.id }}' },
      { memoryStrategy: 'persistent', memoryKey: 'c-' },
    );
    expect(restored).toMatchObject({
      memoryStrategy: 'persistent',
      memoryConfig: { memoryKey: null },
    });
  });

  it('저장한 키가 없고 설정이 표현식이면 범위 키가 필요 없는 요약만 한다', () => {
    const raw = {
      memoryStrategy: 'persistent',
      memoryKey: 'c-{{ $input.id }}',
    };
    const evaluated = { memoryStrategy: 'persistent', memoryKey: 'c-' };
    expect(
      restoreMemorySettings('information_extractor', {}, raw, evaluated),
    ).toEqual({ memoryStrategy: 'manual' });
    expect(
      restoreMemorySettings('ai_agent', {}, raw, evaluated).memoryStrategy,
    ).toBe('summary_buffer');
  });
});

describe('restoreTurnLimits', () => {
  it('노드마다 첫 턴과 같은 기본값을 쓴다', () => {
    expect(restoreTurnLimits('ai_agent', {})).toEqual({
      maxTurns: 20,
      maxToolCalls: 10,
    });
    expect(restoreTurnLimits('information_extractor', {}).maxTurns).toBe(10);
  });

  it('턴 한도의 0 은 그대로 두고 도구 호출 한도의 0 은 기본값으로 바꾼다', () => {
    expect(
      restoreTurnLimits('ai_agent', { maxTurns: 0, maxToolCalls: 0 }),
    ).toEqual({ maxTurns: 0, maxToolCalls: 10 });
  });
});
