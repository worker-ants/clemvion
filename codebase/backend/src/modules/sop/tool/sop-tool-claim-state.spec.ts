import {
  CAFE24_CLAIM_CREATE_OPERATIONS,
  CLAIM_STATE_CHECK_OPERATION,
  claimStateCheckParams,
  claimTargetItemCodes,
  isCafe24ClaimCreate,
  itemAlreadyClaimed,
  judgeClaimState,
} from './sop-tool-claim-state';

// REQ-SOPTOOL-047 · `CLE-SOP-TOOL-SERVICE` 「클레임 상태 확인」
describe('Cafe24 claim state check', () => {
  describe('operations', () => {
    it('클레임 생성 operation 은 요청 셋 · 직접 처리 셋, 모두 여섯이다', () => {
      expect([...CAFE24_CLAIM_CREATE_OPERATIONS].sort()).toEqual([
        'cancellationrequests_create',
        'exchangerequests_create_bulk',
        'order_cancellation_create',
        'order_exchange_create',
        'order_return_create',
        'returnrequests_create',
      ]);
      expect(CLAIM_STATE_CHECK_OPERATION).toBe('order_items_list');
    });

    it.each([...CAFE24_CLAIM_CREATE_OPERATIONS])(
      'Cafe24 %s 는 상태 확인 대상이다',
      (operationId) => {
        expect(
          isCafe24ClaimCreate({ service: 'cafe24', operationId, params: {} }),
        ).toBe(true);
      },
    );

    it('다른 Cafe24 쓰기 · MakeShop · HTTP 는 대상이 아니다', () => {
      expect(
        isCafe24ClaimCreate({
          service: 'cafe24',
          operationId: 'order_memos_create',
          params: {},
        }),
      ).toBe(false);
      expect(
        isCafe24ClaimCreate({
          service: 'makeshop',
          operationId: 'returnrequests_create',
          params: {},
        }),
      ).toBe(false);
      expect(
        isCafe24ClaimCreate({
          service: 'http',
          request: { method: 'POST', url: 'https://example.com' },
        } as never),
      ).toBe(false);
    });
  });

  describe('claimStateCheckParams', () => {
    it('주 호출 입력의 order_id 만 넘긴다', () => {
      expect(
        claimStateCheckParams({
          order_id: 'O-1',
          reason_type: 'A',
          items: [{ order_item_code: 'O-1-1', quantity: 1 }],
        }),
      ).toEqual({ order_id: 'O-1' });
    });

    it('주 호출에 shop_no 가 있으면 같은 쇼핑몰을 읽게 함께 넘긴다', () => {
      expect(claimStateCheckParams({ order_id: 'O-1', shop_no: 2 })).toEqual({
        order_id: 'O-1',
        shop_no: 2,
      });
    });

    it('order_id 가 없으면 키를 빼고 넘긴다', () => {
      expect(claimStateCheckParams({ reason: 'x' })).toEqual({});
    });
  });

  describe('claimTargetItemCodes', () => {
    it('items[].order_item_code 가 대상이다', () => {
      expect(
        claimTargetItemCodes({
          items: [
            { order_item_code: 'O-1-1', quantity: 1 },
            { order_item_code: 'O-1-3', quantity: 2 },
          ],
        }),
      ).toEqual(new Set(['O-1-1', 'O-1-3']));
    });

    it('숫자 품목 코드는 글자로 바꾼다', () => {
      expect(claimTargetItemCodes({ items: [{ order_item_code: 7 }] })).toEqual(
        new Set(['7']),
      );
    });

    it.each<[string, Record<string, unknown>]>([
      ['items 가 없다', { order_id: 'O-1' }],
      ['items 가 비었다', { items: [] }],
      ['items 가 배열이 아니다', { items: { order_item_code: 'O-1-1' } }],
      [
        '코드가 없는 원소가 섞였다',
        { items: [{ order_item_code: 'O-1-1' }, { quantity: 1 }] },
      ],
      ['코드가 빈 글자다', { items: [{ order_item_code: '  ' }] }],
      ['원소가 객체가 아니다', { items: ['O-1-1'] }],
    ])('%s → 주문의 모든 품목이 대상(null)', (_label, params) => {
      expect(claimTargetItemCodes(params)).toBeNull();
    });
  });

  describe('itemAlreadyClaimed', () => {
    it.each<[string, Record<string, unknown>, boolean]>([
      ['claim_code 가 있다', { claim_code: 'R20240101-0000001' }, true],
      ['claim_code 가 null', { claim_code: null, order_status: 'N40' }, false],
      ['claim_code 가 빈 글자', { claim_code: '', order_status: 'N40' }, false],
      ['claim_code 가 공백뿐', { claim_code: '  ' }, false],
      ['order_status 가 C 로 시작', { order_status: 'C00' }, true],
      ['order_status 가 R 로 시작', { order_status: 'R10' }, true],
      ['order_status 가 E 로 시작', { order_status: 'E00' }, true],
      ['order_status 가 N40', { order_status: 'N40' }, false],
      ['status_code C1', { status_code: 'C1' }, true],
      ['status_code C2', { status_code: 'C2' }, true],
      ['status_code C3', { status_code: 'C3' }, true],
      ['status_code E1', { status_code: 'E1' }, true],
      ['status_code N1', { status_code: 'N1' }, false],
      ['필드가 없다', {}, false],
    ])('%s → %s', (_label, item, expected) => {
      expect(itemAlreadyClaimed(item)).toBe(expected);
    });

    it('claim_code 가 글자가 아닌 값이면 접수된 것으로 본다', () => {
      expect(itemAlreadyClaimed({ claim_code: 12 })).toBe(true);
    });
  });

  describe('judgeClaimState', () => {
    const item1Free = {
      order_item_code: 'O-1-1',
      claim_code: null,
      order_status: 'N40',
    };
    const item2Claimed = {
      order_item_code: 'O-1-2',
      claim_code: 'R2024-1',
      order_status: 'R10',
    };
    const item1Claimed = {
      order_item_code: 'O-1-1',
      claim_code: 'R2024-1',
      order_status: 'R10',
    };
    const item2Free = {
      order_item_code: 'O-1-2',
      claim_code: null,
      order_status: 'N40',
    };

    // 스펙 판정 예시: 반품 요청의 items 에 품목 1 만 넣은 경우
    it('예시 1줄: 품목 2 만 접수됐으면 대상이 아니라 보낸다', () => {
      expect(
        judgeClaimState(
          { items: [item1Free, item2Claimed] },
          new Set(['O-1-1']),
        ),
      ).toBe('clear');
    });

    it('예시 2줄: 대상 품목 1 이 접수됐으면 막는다', () => {
      expect(
        judgeClaimState(
          { items: [item1Claimed, item2Free] },
          new Set(['O-1-1']),
        ),
      ).toBe('already_applied');
    });

    it('품목 코드가 없으면 모든 품목이 대상이라 예시 1줄도 막는다', () => {
      expect(judgeClaimState({ items: [item1Free, item2Claimed] }, null)).toBe(
        'already_applied',
      );
    });

    it('접수된 품목이 없으면 보낸다', () => {
      expect(judgeClaimState({ items: [item1Free, item2Free] }, null)).toBe(
        'clear',
      );
    });

    it('대상 품목 코드가 응답에 없으면 그 코드로는 막지 않는다', () => {
      expect(
        judgeClaimState({ items: [item1Free, item2Claimed] }, new Set(['X'])),
      ).toBe('clear');
    });

    it('숫자 품목 코드도 글자로 견준다', () => {
      expect(
        judgeClaimState(
          { items: [{ order_item_code: 7, order_status: 'C00' }] },
          new Set(['7']),
        ),
      ).toBe('already_applied');
    });

    it.each<[string, unknown]>([
      ['본문이 없다', undefined],
      ['본문이 배열이다', [item1Free]],
      ['items 가 없다', { order: {} }],
      ['items 가 배열이 아니다', { items: item1Free }],
      ['원소가 객체가 아니다', { items: [item1Free, 'O-1-2'] }],
      ['접수된 품목 뒤에 객체가 아닌 원소', { items: [item1Claimed, null] }],
    ])('%s → 판정할 수 없다', (_label, body) => {
      expect(judgeClaimState(body, null)).toBe('malformed');
    });
  });
});
