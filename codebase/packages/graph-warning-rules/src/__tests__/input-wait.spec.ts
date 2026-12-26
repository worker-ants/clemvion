import { INPUT_WAIT_NODE_TYPES, nodeWaitsForInput } from '../index';

const LINK = { type: 'link', url: 'https://example.com' };
const PORT = { type: 'port', id: 'yes' };

const waits = (type: string, config?: Record<string, unknown> | null) =>
  nodeWaitsForInput({ type, config });

describe('nodeWaitsForInput (CLE-EXEC-AWAIT 「입력을 기다리는 노드」)', () => {
  it.each(['form', 'sop_agent'])('%s 는 설정과 상관없이 기다린다', (type) => {
    expect(waits(type)).toBe(true);
    expect(waits(type, null)).toBe(true);
    expect(waits(type, {})).toBe(true);
  });

  it.each(['template', 'table', 'chart', 'carousel'])('%s 는 버튼이 하나라도 있으면 기다린다', (type) => {
    expect(waits(type, { buttons: [PORT] })).toBe(true);
    // 이동만 하는 링크 버튼도 눌릴 때까지 기다린다.
    expect(waits(type, { buttons: [LINK] })).toBe(true);
    expect(waits(type, { buttons: [] })).toBe(false);
    expect(waits(type, {})).toBe(false);
    expect(waits(type)).toBe(false);
    // 핸들러는 배열이 아닌 값을 버튼으로 읽지 않는다.
    expect(waits(type, { buttons: '{{ $node.a.output }}' })).toBe(false);
  });

  it('캐러셀은 모드에 맞는 항목 버튼도 본다', () => {
    expect(waits('carousel', { mode: 'static', items: [{}, { buttons: [LINK] }] })).toBe(true);
    expect(waits('carousel', { mode: 'dynamic', itemButtons: [LINK] })).toBe(true);
    // 모드를 적지 않으면 동적 모드다.
    expect(waits('carousel', { itemButtons: [PORT] })).toBe(true);
    // 다른 모드의 버튼은 화면에 나오지 않는다.
    expect(waits('carousel', { mode: 'static', items: [{}], itemButtons: [PORT] })).toBe(false);
    expect(waits('carousel', { mode: 'dynamic', items: [{ buttons: [PORT] }] })).toBe(false);
    expect(waits('carousel', { mode: 'static', items: [null, 'x', { buttons: [PORT] }] })).toBe(true);
    // 항목 버튼은 캐러셀에만 있다.
    expect(waits('table', { itemButtons: [PORT] })).toBe(false);
  });

  it.each(['ai_agent', 'information_extractor'])('%s 는 멀티턴일 때만 기다린다', (type) => {
    expect(waits(type, { mode: 'multi_turn' })).toBe(true);
    expect(waits(type, { mode: 'single_turn' })).toBe(false);
    expect(waits(type, {})).toBe(false);
  });

  it('워크플로우 호출은 이 노드만 보고 정할 수 없어서 거짓이다', () => {
    expect(waits('workflow', { mode: 'sync', workflowId: 'w1' })).toBe(false);
  });

  it('모르는 유형과 나머지 유형은 기다리지 않는다', () => {
    expect(waits('http_request', { buttons: [PORT] })).toBe(false);
    expect(waits('toString')).toBe(false);
  });

  it('기다릴 수 있는 유형 목록을 내보낸다', () => {
    expect([...INPUT_WAIT_NODE_TYPES].sort()).toEqual(
      [
        'ai_agent',
        'carousel',
        'chart',
        'form',
        'information_extractor',
        'sop_agent',
        'table',
        'template',
      ].sort(),
    );
  });
});
