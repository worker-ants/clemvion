import type { Request, Response } from 'express';

import { currentRequestId, requestContextMiddleware } from './request-context';

describe('currentRequestId', () => {
  it('비동기 문맥 밖에서도 요청 객체로 그 요청의 ID 를 찾는다', () => {
    const first = {} as Request;
    const second = {} as Request;
    const inside: Array<string | undefined> = [];
    for (const req of [first, second]) {
      requestContextMiddleware(req, {} as Response, () => {
        inside.push(currentRequestId());
      });
    }

    expect(currentRequestId()).toBeUndefined();
    expect(currentRequestId(first)).toBe(inside[0]);
    expect(currentRequestId(second)).toBe(inside[1]);
    expect(inside[0]).not.toBe(inside[1]);
  });

  it('모르는 객체와 객체가 아닌 값에는 문맥 밖에서 undefined 다', () => {
    expect(currentRequestId({})).toBeUndefined();
    expect(currentRequestId('x')).toBeUndefined();
    expect(currentRequestId(null)).toBeUndefined();
  });
});
