import {
  ERROR_PORT_ID,
  isValidStablePortId,
  readPortEntries,
  resolveButtonPortId,
  resolveStablePortId,
  routesToErrorPort,
} from '../index';

describe('동적 포트 ID', () => {
  // 엔진이 저장된 연결선의 `sourcePort` 와 문자열로 비교하는 값이다.
  it('에러 포트 ID 는 `error` 다', () => {
    expect(ERROR_PORT_ID).toBe('error');
  });

  it.each([undefined, null, 'vip', 3, {}])(
    '설정 %j 는 배열이 아니라서 빈 목록으로 읽는다',
    (value) => {
      expect(readPortEntries(value)).toEqual([]);
    },
  );

  it('객체가 아닌 항목은 빈 객체로 읽어 순번을 지킨다', () => {
    const entry = { id: 'vip' };
    expect(readPortEntries([null, 'x', entry])).toEqual([{}, {}, entry]);
  });

  it.each([
    ['vip', 'vip'],
    [' vip ', 'vip'],
    ['A_b-9', 'A_b-9'],
    ['a'.repeat(64), 'a'.repeat(64)],
  ])('%j 는 형식에 맞아 %j 로 쓴다', (id, expected) => {
    expect(isValidStablePortId(id)).toBe(true);
    expect(resolveStablePortId(id, 'case_0')).toBe(expected);
  });

  it.each(['', '   ', '한글', 'two words', 'a'.repeat(65), 7, null, undefined])(
    '%j 는 형식에 맞지 않아 순번 ID 를 쓴다',
    (id) => {
      expect(isValidStablePortId(id)).toBe(false);
      expect(resolveStablePortId(id, 'case_0')).toBe('case_0');
    },
  );

  it.each(['yes', ' yes ', '  ', '한글 버튼'])(
    '버튼은 %j 를 고치지 않고 그대로 쓴다',
    (id) => {
      expect(resolveButtonPortId(id, 'btn_0')).toBe(id);
    },
  );

  it.each(['', 7, null, undefined])(
    '버튼 ID 가 %j 면 순번 ID 를 쓴다',
    (id) => {
      expect(resolveButtonPortId(id, 'btn_0')).toBe('btn_0');
    },
  );
});

describe('에러 처리 정책', () => {
  it('「에러 포트로 라우팅」만 에러 포트로 보낸다', () => {
    expect(
      routesToErrorPort({ errorHandling: { policy: 'route_to_error_port' } }),
    ).toBe(true);
  });

  it.each([
    {},
    { errorHandling: null },
    { errorHandling: {} },
    { errorHandling: { policy: 'stop_workflow' } },
    // 엔진이 읽지 않는 옛 평면 키.
    { errorPolicy: 'route_to_error_port' },
  ])('%j 는 에러 포트로 보내지 않는다', (config) => {
    expect(routesToErrorPort(config)).toBe(false);
  });
});
