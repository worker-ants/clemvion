/**
 * 권한 범위 판정([CLE-NODE-INT-COMMON-OPS-RESULT] 「권한 범위」) 단위 테스트.
 */
import type { Integration } from '../../../modules/integrations/entities/integration.entity';
import { makeCafe24Integration } from '../ops-pin/__test-utils__/ops-pin-fixtures';
import { grantedScopesOf, scopeStatusOf } from './scope-status';

function withScopes(scopes: unknown): Integration {
  const base = makeCafe24Integration();
  return makeCafe24Integration({
    credentials: { ...base.credentials, scopes },
  });
}

describe('grantedScopesOf', () => {
  it('배열이면 비어 있지 않은 문자열만 모은다', () => {
    expect(
      grantedScopesOf(
        withScopes(['mall.read_product', '', 3, null, 'mall.read_order']),
      ),
    ).toEqual(new Set(['mall.read_product', 'mall.read_order']));
  });

  it.each([
    ['없음', undefined],
    ['문자열', 'mall.read_product'],
    ['객체', { 0: 'mall.read_product' }],
  ])('배열이 아니면(%s) null 이다', (_label, scopes) => {
    expect(grantedScopesOf(withScopes(scopes))).toBeNull();
  });

  it('자격 증명 자체가 없으면 null 이다', () => {
    expect(
      grantedScopesOf(
        makeCafe24Integration({
          credentials: undefined as unknown as Integration['credentials'],
        }),
      ),
    ).toBeNull();
  });

  it('빈 배열은 빈 집합이다', () => {
    expect(grantedScopesOf(withScopes([]))).toEqual(new Set());
  });
});

describe('scopeStatusOf', () => {
  it('목록에 있으면 granted', () => {
    expect(
      scopeStatusOf(withScopes(['mall.read_product']), 'mall.read_product'),
    ).toBe('granted');
  });

  it('목록에 없으면 missing', () => {
    expect(
      scopeStatusOf(withScopes(['mall.read_order']), 'mall.read_product'),
    ).toBe('missing');
  });

  it('빈 목록이면 missing', () => {
    expect(scopeStatusOf(withScopes([]), 'mall.read_product')).toBe('missing');
  });

  it('목록이 없으면 unknown', () => {
    expect(scopeStatusOf(withScopes(undefined), 'mall.read_product')).toBe(
      'unknown',
    );
  });

  it('모르는 operation(권한 범위 null)은 목록과 상관없이 missing', () => {
    expect(scopeStatusOf(withScopes(undefined), null)).toBe('missing');
    expect(scopeStatusOf(withScopes(['mall.read_product']), null)).toBe(
      'missing',
    );
  });
});
