import { ERROR_PORT_ID } from '@workflow/graph-warning-rules';
import { RESERVED_ERROR_PORT_ID } from './port-id.util';
import { RESERVED_ERROR_PORT_ID as REEXPORTED } from './button-slug.util';

describe('RESERVED_ERROR_PORT_ID', () => {
  // 규칙 자체의 시험은 `@workflow/graph-warning-rules` 의 `port-id.spec.ts` 에 있다.
  it('캔버스와 순환 경고가 쓰는 값과 같은 상수다', () => {
    expect(RESERVED_ERROR_PORT_ID).toBe(ERROR_PORT_ID);
    expect(REEXPORTED).toBe(ERROR_PORT_ID);
  });
});
