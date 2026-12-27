import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ChangeSharedTemplateTargetsDto } from './change-shared-template-targets.dto';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'aaaaaaaa-0000-4000-8000-000000000002';

/** 전역 ValidationPipe 와 같은 옵션으로 검사해 실패한 속성을 모은다. */
async function failed(plain: object): Promise<string[]> {
  const errors = await validate(
    plainToInstance(ChangeSharedTemplateTargetsDto, plain),
    { whitelist: true, forbidNonWhitelisted: true },
  );
  return errors.map((error) => error.property);
}

describe('ChangeSharedTemplateTargetsDto', () => {
  it.each([
    ['둘 다 없음', {}],
    ['빈 목록', { addWorkspaceIds: [], removeWorkspaceIds: [] }],
    ['서로 다른 대상', { addWorkspaceIds: [A], removeWorkspaceIds: [B] }],
    ['한 목록에서 겹친 값', { addWorkspaceIds: [A, A] }],
    ['상한보다 긴 목록', { addWorkspaceIds: Array<string>(60).fill(A) }],
  ])('%s 은 받는다', async (_label, plain) => {
    expect(await failed(plain)).toEqual([]);
  });

  it.each([
    ['같은 값', A],
    ['대문자로 적은 같은 값', A.toUpperCase()],
  ])(
    '같은 워크스페이스가 두 목록에 함께 있으면 거절한다: %s',
    async (_label, id) => {
      expect(
        await failed({ addWorkspaceIds: [B, A], removeWorkspaceIds: [id] }),
      ).toEqual(['addWorkspaceIds']);
    },
  );

  it.each(['addWorkspaceIds', 'removeWorkspaceIds'])(
    '%s 는 null · 배열이 아닌 값 · UUID 가 아닌 원소를 거절한다',
    async (field) => {
      for (const value of [null, A, ['not-a-uuid'], [1]]) {
        expect(await failed({ [field]: value })).toEqual([field]);
      }
    },
  );
});
