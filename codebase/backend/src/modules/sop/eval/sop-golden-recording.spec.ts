import {
  parseSopGoldenRecording,
  SopGoldenRecordingError,
} from './sop-golden-recording';

const meta = {
  promptVersion: 'sop.judge.semantic_value@1',
  promptHash: 'abcdef123456',
  provider: 'gemini',
  model: 'gemini-test',
  durationMs: 812,
  finish: 'stop',
  usage: { input: 10, output: 3 },
};

function recording(calls: unknown): unknown {
  return {
    recordedAt: '2026-12-11T00:00:00.000Z',
    provider: 'gemini',
    model: 'gemini-test',
    generation: {},
    prompts: {
      'sop.judge.semantic_value': 'sop.judge.semantic_value@1:abcdef123456',
    },
    scenarios: { s1: { ok: true, failures: [] } },
    calls,
  };
}

describe('parseSopGoldenRecording', () => {
  it('연산마다 결과 모양을 확인해 읽는다', () => {
    const parsed = parseSopGoldenRecording(
      recording({
        s1: {
          k1: [
            {
              op: 'classify',
              result: { primary: 'sym.power', others: [] },
              meta,
            },
          ],
          k2: [
            {
              op: 'extract',
              result: {
                values: { 주문번호: { value: 'A1001', evidence: [0, 5] } },
              },
              meta,
            },
          ],
          k3: [
            { op: 'judge', result: { verdict: 'true', reason: '맞다' }, meta },
          ],
          k4: [{ op: 'compose', result: { text: '안녕하세요' }, meta }],
        },
      }),
    );
    expect(Object.keys(parsed.calls.s1)).toEqual(['k1', 'k2', 'k3', 'k4']);
    expect(parsed.calls.s1.k3[0]).toEqual({
      op: 'judge',
      result: { verdict: 'true', reason: '맞다' },
      meta,
    });
  });

  it('임베딩은 있을 때만 둔다', () => {
    const parsed = parseSopGoldenRecording({
      ...(recording({}) as object),
      embeddings: { 반품: [0.1, 0.2] },
    });
    expect(parsed.embeddings).toEqual({ 반품: [0.1, 0.2] });
    expect(parseSopGoldenRecording(recording({})).embeddings).toBeUndefined();
  });

  it.each([
    [
      '연산과 맞지 않는 결과',
      {
        s1: {
          k: [{ op: 'judge', result: { verdict: true, reason: 'x' }, meta }],
        },
      },
    ],
    ['모르는 연산', { s1: { k: [{ op: 'select', result: {}, meta }] } }],
    ['빈 응답 목록', { s1: { k: [] } }],
    [
      '프롬프트 해시 없는 meta',
      {
        s1: {
          k: [
            {
              op: 'compose',
              result: { text: 'x' },
              meta: { promptVersion: 'v', durationMs: 1 },
            },
          ],
        },
      },
    ],
  ])('%s 는 위치를 담아 거절한다', (_name, calls) => {
    expect(() => parseSopGoldenRecording(recording(calls))).toThrow(
      SopGoldenRecordingError,
    );
    expect(() => parseSopGoldenRecording(recording(calls))).toThrow(
      /calls\.s1\.k/,
    );
  });

  it('머리 필드가 빠지면 거절한다', () => {
    const { model: _model, ...rest } = recording({}) as Record<string, unknown>;
    expect(() => parseSopGoldenRecording(rest)).toThrow(/model/);
  });
});
