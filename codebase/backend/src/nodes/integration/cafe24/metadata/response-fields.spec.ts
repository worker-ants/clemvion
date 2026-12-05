import {
  CAFE24_CATALOG_DIR,
  buildCafe24ResponseFields,
  collectResponseTables,
} from '../../../../scripts/generate-cafe24-response-fields';
import { listAllCafe24Operations } from './index';
import { CAFE24_RESPONSE_FIELDS } from './response-fields.generated';

/**
 * 응답 필드 생성 파일이 카탈로그 필드 문서와 같은지 본다([CLE-C24-META] §9 「응답 필드」).
 * 필드 문서를 고쳤으면 `pnpm --filter backend generate:cafe24-response-fields` 로 생성 파일을 다시 만든다.
 */
describe('CAFE24_RESPONSE_FIELDS', () => {
  const rebuilt = buildCafe24ResponseFields(
    collectResponseTables(CAFE24_CATALOG_DIR),
    listAllCafe24Operations(),
  );

  it('카탈로그 필드 문서에서 다시 만든 값과 같다', () => {
    expect(CAFE24_RESPONSE_FIELDS).toEqual(rebuilt);
  });

  it('키는 메타데이터에 있는 operation 의 카탈로그 키다', () => {
    const keys = new Set(
      listAllCafe24Operations().map(
        ({ resource, operation }) => `cafe24.${resource}.${operation.id}`,
      ),
    );
    const unknown = Object.keys(CAFE24_RESPONSE_FIELDS).filter(
      (key) => !keys.has(key),
    );
    expect(unknown).toEqual([]);
  });

  it('중첩 경로는 점으로 잇고 배열 첨자를 적지 않는다', () => {
    const orderGet = CAFE24_RESPONSE_FIELDS['cafe24.order.order_get'];
    expect(orderGet).toEqual(
      expect.arrayContaining(['order', 'order.order_id', 'order.member_id']),
    );
    const cancellationGet =
      CAFE24_RESPONSE_FIELDS['cafe24.order.cancellation_get'];
    expect(cancellationGet).toEqual(
      expect.arrayContaining([
        'cancellation.refund_amounts',
        'cancellation.refund_amounts.payment_method',
      ]),
    );
    const all = Object.values(CAFE24_RESPONSE_FIELDS).flat();
    expect(all.filter((path) => /[[\]]/.test(path))).toEqual([]);
  });

  it('operation 안에서 경로가 겹치지 않는다', () => {
    const duplicated = Object.entries(CAFE24_RESPONSE_FIELDS)
      .filter(([, paths]) => new Set(paths).size !== paths.length)
      .map(([key]) => key);
    expect(duplicated).toEqual([]);
  });
});
