import {
  loadSopTemplateWorld,
  resolveSopTemplateData,
  SOP_TEMPLATE_NOW,
  sopTemplateOrderDate,
} from './sop-template-world';

describe('SOP 템플릿 픽스처 세계', () => {
  const world = loadSopTemplateWorld();

  it('오늘은 KST 2026-12-12 정오다', () => {
    expect(SOP_TEMPLATE_NOW.toISOString()).toBe('2026-12-12T03:00:00.000Z');
    expect(world.now).toBe(SOP_TEMPLATE_NOW);
  });

  it('주문일 오프셋을 오늘의 KST 날짜 기준 KST 자정으로 편다', () => {
    expect(sopTemplateOrderDate(SOP_TEMPLATE_NOW, -5)).toBe(
      '2026-12-07T00:00:00+09:00',
    );
    expect(sopTemplateOrderDate(SOP_TEMPLATE_NOW, 0)).toBe(
      '2026-12-12T00:00:00+09:00',
    );
    // UTC 로는 전날 밤이어도 KST 날짜를 쓴다
    expect(sopTemplateOrderDate(new Date('2026-12-11T16:00:00.000Z'), -1)).toBe(
      '2026-12-11T00:00:00+09:00',
    );
  });

  it('픽스처를 펼 때마다 새 행을 만든다', () => {
    const a = resolveSopTemplateData(world.raw);
    const b = resolveSopTemplateData(world.raw);
    a.orders[0].items[0].claim_code = 'X';
    expect(b.orders[0].items[0].claim_code).toBe('');
    expect(world.raw.orders[0].items[0].claim_code).toBe('');
    expect(a.orders[0].order.order_date).toBe('2026-12-07T00:00:00+09:00');
  });

  it('principal 의 회원 ID 출처는 픽스처 쇼핑몰이다', () => {
    expect(world.raw.mallId).toBe('clemvion-eval');
    for (const principal of Object.values(world.principals)) {
      expect(principal.identity.source).toEqual({
        service: 'cafe24',
        mallId: 'clemvion-eval',
      });
      expect(principal.roles.length).toBeGreaterThan(0);
    }
    expect(world.principals.kim.identity.userId).toBe('cus_kim');
  });

  it('절차집은 cafe24-cs-standard 템플릿을 컴파일한 것이다', () => {
    expect(world.book.tools.map((t) => t.id)).toEqual(
      expect.arrayContaining([
        'orders.listByCustomer',
        'orders.get',
        'orders.cancel',
        'knowledge.search',
      ]),
    );
  });

  it('도구는 시나리오마다 새로 만든다', () => {
    const options = {
      now: world.now,
      bookOf: () => world.book,
      roles: ['customer'],
    };
    expect(world.createTools(options)).not.toBe(world.createTools(options));
  });
});
