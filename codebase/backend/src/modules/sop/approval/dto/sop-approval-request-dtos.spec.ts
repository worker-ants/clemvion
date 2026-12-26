import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DecideSopApprovalRequestDto } from './decide-sop-approval-request.dto';
import { QuerySopApprovalRequestDto } from './query-sop-approval-request.dto';

/** 전역 ValidationPipe 와 같은 옵션으로 검사해 실패한 속성을 모은다. */
async function failed<T extends object>(
  cls: new () => T,
  plain: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, plain), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((error) => error.property);
}

describe('DecideSopApprovalRequestDto', () => {
  const check = (plain: Record<string, unknown>) =>
    failed(DecideSopApprovalRequestDto, { decision: 'reject', ...plain });

  it.each(['approve', 'reject'])('%s 를 받는다', async (decision) => {
    expect(await check({ decision })).toEqual([]);
  });

  it.each(['approved', 'expire', '', null, undefined])(
    '결정이 %s 이면 거절한다',
    async (decision) => {
      expect(await check({ decision })).toEqual(['decision']);
    },
  );

  it.each(['memo', 'customerMessage'])(
    '%s 는 500자까지 받고 NUL 문자는 받지 않는다',
    async (name) => {
      expect(await check({ [name]: 'ㄱ'.repeat(500) })).toEqual([]);
      expect(await check({ [name]: 'ㄱ'.repeat(501) })).toEqual([name]);
      expect(await check({ [name]: 'a\u0000b' })).toEqual([name]);
      expect(await check({ [name]: 1 })).toEqual([name]);
    },
  );

  it('고객 안내의 공백을 지우지 않는다', () => {
    const dto = plainToInstance(DecideSopApprovalRequestDto, {
      decision: 'reject',
      customerMessage: ' 안내\n',
    });
    expect(dto.customerMessage).toBe(' 안내\n');
  });
});

describe('QuerySopApprovalRequestDto', () => {
  it('비워 두면 첫 페이지의 20건이다', () => {
    const dto = plainToInstance(QuerySopApprovalRequestDto, {});
    expect(dto).toMatchObject({ page: 1, limit: 20 });
  });

  it.each(['pending', 'approved', 'rejected', 'expired', 'closed', 'all'])(
    '상태 %s 를 받는다',
    async (status) => {
      expect(await failed(QuerySopApprovalRequestDto, { status })).toEqual([]);
    },
  );

  it.each([
    ['status', 'open'],
    ['approvalRequestId', 'abc'],
    ['limit', '101'],
    ['sort', 'created_at'],
    ['order', 'asc'],
    ['search', '취소'],
  ])('%s=%s 는 거절한다', async (name, value) => {
    expect(await failed(QuerySopApprovalRequestDto, { [name]: value })).toEqual(
      [name],
    );
  });
});
