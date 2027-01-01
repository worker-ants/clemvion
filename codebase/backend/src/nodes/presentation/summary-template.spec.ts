import {
  evaluateWarnings,
  renderSummaryTemplate,
} from '@workflow/node-summary';
import type { NodeComponentMetadata } from '../core/node-component.interface';
import {
  carouselNodeConfigSchema,
  carouselNodeMetadata,
} from './carousel/carousel.schema';
import { chartConfigSchema, chartMetadata } from './chart/chart.schema';
import { formNodeConfigSchema, formNodeMetadata } from './form/form.schema';
import { tableNodeConfigSchema, tableNodeMetadata } from './table/table.schema';

/**
 * 네 노드 스펙 「설정 요약」 표의 포맷을 실제 요약 줄과 대조한다
 * (CLE-NODE-CAROUSEL · CLE-NODE-TABLE · CLE-NODE-CHART · CLE-NODE-FORM).
 * 설정은 저장 경로처럼 스키마 기본값을 채워 넣는다.
 */
type Case = [label: string, config: Record<string, unknown>, expected: string];

const button = (id: string) => ({ id, label: id, type: 'port' });
const columns = ['a', 'b', 'c'].map((field) => ({ field, label: field }));
const fields = ['a', 'b', 'c'].map((name) => ({ name, type: 'text' }));
const axes = { xAxis: { field: 'month' }, yAxis: { field: 'revenue' } };

function summaryOf(
  metadata: NodeComponentMetadata,
  config: Record<string, unknown>,
): string | undefined {
  // 차단 경고가 있으면 캔버스는 요약 대신 경고를 보인다. 입력이 그 경우가 아닌지 먼저 본다.
  expect(evaluateWarnings(config, metadata.warningRules)).toEqual([]);
  return renderSummaryTemplate(metadata.summaryTemplate, config)?.text;
}

describe('Presentation 노드의 설정 요약 줄', () => {
  it.each<Case>([
    ['동적, 버튼 없음', { titleField: 'name' }, 'card · name'],
    [
      '동적, 버튼 있음',
      { titleField: 'name', buttons: ['a', 'b', 'c'].map(button) },
      'card · 3 buttons',
    ],
    [
      '정적, 버튼 없음',
      { mode: 'static', layout: 'image', items: [{ title: 'A' }, {}] },
      'image · 2 items',
    ],
    [
      '정적, 버튼 있음',
      { mode: 'static', items: [{ title: 'A' }], buttons: [button('a')] },
      'card · 1 buttons',
    ],
    [
      '정적으로 바꾼 뒤 titleField 가 남은 설정',
      { mode: 'static', titleField: 'name', items: [{ title: 'A' }] },
      'card · 1 items',
    ],
  ])('Carousel: %s', (_label, config, expected) => {
    const parsed = carouselNodeConfigSchema.parse(config);
    expect(summaryOf(carouselNodeMetadata, parsed)).toBe(expected);
  });

  it('Carousel: layout 이 저장되지 않은 설정은 card 로 적는다', () => {
    const config = { mode: 'dynamic', titleField: 'name' };
    expect(summaryOf(carouselNodeMetadata, config)).toBe('card · name');
  });

  it.each<Case>([
    ['버튼 없음, pagination 켬', { columns }, '3 columns · pagination'],
    ['버튼 없음, pagination 끔', { columns, pagination: false }, '3 columns'],
    [
      '버튼 있음(pagination 은 붙이지 않는다)',
      { columns, buttons: [button('a'), button('b')] },
      '3 columns · 2 buttons',
    ],
  ])('Table: %s', (_label, config, expected) => {
    const parsed = tableNodeConfigSchema.parse(config);
    expect(summaryOf(tableNodeMetadata, parsed)).toBe(expected);
  });

  it.each<Case>([
    ['버튼 없음', axes, 'bar · month / revenue'],
    [
      '버튼 있음',
      { ...axes, chartType: 'line', buttons: [button('a'), button('b')] },
      'line · 2 buttons',
    ],
  ])('Chart: %s', (_label, config, expected) => {
    const parsed = chartConfigSchema.parse(config);
    expect(summaryOf(chartMetadata, parsed)).toBe(expected);
  });

  it.each<Case>([
    ['제목 있음', { fields, title: 'Approval' }, '3 fields · "Approval"'],
    ['제목 없음', { fields }, '3 fields'],
  ])('Form: %s', (_label, config, expected) => {
    const parsed = formNodeConfigSchema.parse(config);
    expect(summaryOf(formNodeMetadata, parsed)).toBe(expected);
  });
});
