import { HttpException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import { CustomValidationPipe } from '../../../common/pipes/validation.pipe';
import type { User } from '../../users/entities/user.entity';
import type { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { CreateSopScenarioDto } from './dto/create-sop-scenario.dto';
import { UpdateSopScenarioDto } from './dto/update-sop-scenario.dto';
import type { SopScenarioDefinition } from './sop-scenario-definition';
import type { SopScenario } from './sop-scenario.entity';
import type {
  SopScenarioListRow,
  SopScenarioResultRow,
} from './sop-scenario.query';
import { SopScenariosService } from './sop-scenarios.service';

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const BOOK_ID = '22222222-2222-4222-8222-222222222222';
const SCENARIO_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const scope = { workspaceId: WORKSPACE_ID, bookId: BOOK_ID };
const AT = new Date('2026-12-25T00:00:00Z');

const definition: SopScenarioDefinition = {
  now: '2026-12-25T10:00:00+09:00',
  customer: { verified: false },
  tools: {},
  turns: [{ input: { kind: 'message', text: '주문을 취소하고 싶어요' } }],
};

const stored = (patch: Partial<SopScenario> = {}): SopScenario => ({
  id: SCENARIO_ID,
  workspaceId: WORKSPACE_ID,
  procedureBookId: BOOK_ID,
  name: '배송 전 취소',
  definition,
  revision: 3,
  createdBy: USER_ID,
  updatedBy: USER_ID,
  createdAt: AT,
  updatedAt: AT,
  ...patch,
});

const lock = {
  setLock: jest.fn().mockReturnThis(),
  select: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  andWhere: jest.fn().mockReturnThis(),
  getOne: jest.fn(),
};
const books = { findOne: jest.fn(), createQueryBuilder: jest.fn(() => lock) };
const scenarios = {
  findOneBy: jest.fn(),
  countBy: jest.fn(),
  create: jest.fn((value: unknown) => value),
  save: jest.fn(),
  update: jest.fn(),
  delete: jest.fn(),
};
const users = { find: jest.fn() };
const query = jest.fn();
const manager = {
  query,
  getRepository: (entity: { name: string }) =>
    entity.name === 'SopScenario' ? scenarios : books,
};
const dataSource = {
  manager,
  transaction: jest.fn((work: (m: typeof manager) => unknown) => work(manager)),
};
const service = new SopScenariosService(
  books as unknown as Repository<ProcedureBook>,
  scenarios as unknown as Repository<SopScenario>,
  users as unknown as Repository<User>,
  dataSource as unknown as DataSource,
);

/** 던진 HTTP 에러의 상태와 본문 */
async function failureOf(work: Promise<unknown>) {
  const error = await work.then(
    () => {
      throw new Error('에러가 나지 않았다');
    },
    (err: unknown) => err,
  );
  if (!(error instanceof HttpException)) throw error;
  return { status: error.getStatus(), body: error.getResponse() };
}

beforeEach(() => {
  jest.clearAllMocks();
  books.findOne.mockResolvedValue({ id: BOOK_ID });
  lock.getOne.mockResolvedValue({ id: BOOK_ID });
  scenarios.findOneBy.mockResolvedValue(stored());
  scenarios.countBy.mockResolvedValue(0);
  scenarios.save.mockImplementation((value: Partial<SopScenario>) =>
    Promise.resolve(stored(value)),
  );
  scenarios.update.mockResolvedValue({ affected: 1 });
  scenarios.delete.mockResolvedValue({ affected: 1 });
  users.find.mockResolvedValue([{ id: USER_ID, name: '김편집' }]);
  query.mockResolvedValue([]);
});

describe('만들기 (REQ-SOPSCENARIO-001)', () => {
  const create = (patch: Partial<CreateSopScenarioDto> = {}) =>
    service.create(scope, USER_ID, {
      name: '새 시나리오',
      definition,
      ...patch,
    });

  it('revision 1 로 절차집과 워크스페이스에 묶어 만든다', async () => {
    await expect(create()).resolves.toMatchObject({
      name: '새 시나리오',
      revision: 1,
      definition,
      updatedBy: { id: USER_ID, name: '김편집' },
      results: [],
    });
    expect(scenarios.save).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      procedureBookId: BOOK_ID,
      name: '새 시나리오',
      definition,
      revision: 1,
      createdBy: USER_ID,
      updatedBy: USER_ID,
    });
  });

  it('정의가 틀리면 DB 를 건드리지 않고 400 과 틀린 자리를 돌려준다', async () => {
    const wrong = {
      ...definition,
      customer: { verified: true },
      turns: [{ input: { kind: 'message', text: ' ' } }],
      extra: 1,
    };
    const { status, body } = await failureOf(create({ definition: wrong }));
    expect(status).toBe(400);
    expect(body).toMatchObject({ code: 'VALIDATION_ERROR' });
    const { details } = body as {
      details: Array<{ field: string; code: string }>;
    };
    expect(details.map((item) => item.field)).toEqual(
      expect.arrayContaining([
        'definition',
        'definition.customer.userId',
        'definition.turns[0].input.text',
      ]),
    );
    expect(details.every((item) => item.code === 'INVALID_FIELD')).toBe(true);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('절차집 행을 잠그고 센 수가 49 면 만들고 50 이면 422 로 거절한다', async () => {
    scenarios.countBy.mockResolvedValue(49);
    await create();
    expect(lock.setLock).toHaveBeenCalledWith('pessimistic_write');
    expect(lock.andWhere).toHaveBeenCalledWith(
      'pb.workspace_id = :workspaceId',
      { workspaceId: WORKSPACE_ID },
    );
    expect(scenarios.countBy).toHaveBeenCalledWith({
      procedureBookId: BOOK_ID,
      workspaceId: WORKSPACE_ID,
    });

    scenarios.save.mockClear();
    scenarios.countBy.mockResolvedValue(50);
    const { status, body } = await failureOf(create());
    expect(status).toBe(422);
    expect(body).toMatchObject({ code: 'SOP_SCENARIO_LIMIT_EXCEEDED' });
    expect(scenarios.save).not.toHaveBeenCalled();
  });

  it('절차집이 없으면 404 다', async () => {
    lock.getOne.mockResolvedValue(null);
    const { status } = await failureOf(create());
    expect(status).toBe(404);
    expect(scenarios.save).not.toHaveBeenCalled();
  });
});

describe('고치기 (REQ-SOPSCENARIO-001)', () => {
  const update = (dto: UpdateSopScenarioDto) =>
    service.update(scope, SCENARIO_ID, USER_ID, dto);

  it('revision 을 조건으로 걸고 준 필드와 revision 만 바꾼다', async () => {
    await update({ name: '새 이름', expectedRevision: 3 });
    const [where, set] = scenarios.update.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ];
    expect(where).toEqual({
      id: SCENARIO_ID,
      procedureBookId: BOOK_ID,
      workspaceId: WORKSPACE_ID,
      revision: 3,
    });
    expect(Object.keys(set).sort()).toEqual(['name', 'revision', 'updatedBy']);
    expect((set.revision as () => string)()).toBe('revision + 1');
  });

  it('그 사이 바뀌었으면 409 와 지금 revision 을 돌려준다', async () => {
    scenarios.update.mockResolvedValue({ affected: 0 });
    scenarios.findOneBy.mockResolvedValue(stored({ revision: 5 }));
    const { status, body } = await failureOf(
      update({ definition, expectedRevision: 3 }),
    );
    expect(status).toBe(409);
    expect(body).toMatchObject({
      code: 'SOP_SCENARIO_REVISION_CONFLICT',
      details: { currentRevision: 5 },
    });
  });

  it('바꿀 필드가 없으면 쓰지 않고 revision 만 견준다', async () => {
    await expect(update({ expectedRevision: 3 })).resolves.toMatchObject({
      revision: 3,
    });
    const { status } = await failureOf(update({ expectedRevision: 2 }));
    expect(status).toBe(409);
    expect(scenarios.update).not.toHaveBeenCalled();
  });

  it('지워진 시나리오는 404 다', async () => {
    scenarios.update.mockResolvedValue({ affected: 0 });
    scenarios.findOneBy.mockResolvedValue(null);
    const { status, body } = await failureOf(
      update({ name: '새 이름', expectedRevision: 3 }),
    );
    expect(status).toBe(404);
    expect(body).toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
  });
});

describe('워크스페이스 경계 (REQ-SOPSCENARIO-013)', () => {
  it.each([
    ['목록', () => service.list(scope)],
    ['조회', () => service.get(scope, SCENARIO_ID)],
    [
      '고치기',
      () =>
        service.update(scope, SCENARIO_ID, USER_ID, {
          name: '이름',
          expectedRevision: 3,
        }),
    ],
    ['지우기', () => service.remove(scope, SCENARIO_ID)],
  ])('%s 는 절차집이 없으면 시나리오를 보지 않고 404 다', async (_, work) => {
    books.findOne.mockResolvedValue(null);
    const { status } = await failureOf(work());
    expect(status).toBe(404);
    expect(books.findOne).toHaveBeenCalledWith({
      where: { id: BOOK_ID, workspaceId: WORKSPACE_ID },
      select: { id: true },
    });
    expect(query).not.toHaveBeenCalled();
    expect(scenarios.update).not.toHaveBeenCalled();
    expect(scenarios.delete).not.toHaveBeenCalled();
  });

  it('다른 절차집의 시나리오는 조회도 지우기도 404 다', async () => {
    const where = {
      id: SCENARIO_ID,
      procedureBookId: BOOK_ID,
      workspaceId: WORKSPACE_ID,
    };
    scenarios.findOneBy.mockResolvedValue(null);
    expect((await failureOf(service.get(scope, SCENARIO_ID))).status).toBe(404);
    expect(scenarios.findOneBy).toHaveBeenCalledWith(where);

    scenarios.delete.mockResolvedValue({ affected: 0 });
    expect((await failureOf(service.remove(scope, SCENARIO_ID))).status).toBe(
      404,
    );
    expect(scenarios.delete).toHaveBeenCalledWith(where);
  });
});

describe('마지막 결과 (REQ-SOPSCENARIO-011)', () => {
  const row = (
    patch: Partial<SopScenarioListRow> = {},
  ): SopScenarioListRow => ({
    id: SCENARIO_ID,
    name: '배송 전 취소',
    revision: 3,
    turnCount: 1,
    updatedBy: USER_ID,
    updatedAt: AT,
    activeRunId: null,
    ...patch,
  });
  const result = (
    id: string,
    patch: Partial<SopScenarioResultRow> = {},
  ): SopScenarioResultRow => ({
    id,
    runId: `run-${id}`,
    scenarioId: SCENARIO_ID,
    scenarioRevision: 3,
    status: 'passed',
    stopReason: null,
    draftRevision: 7,
    version: null,
    model: 'gpt-5-mini',
    requestedAt: AT,
    ...patch,
  });

  it('초안과 승인 버전을 따로 싣고 skipped 는 넘긴다', async () => {
    query.mockResolvedValueOnce([
      row(),
      row({ id: 'other', activeRunId: 'active' }),
    ]);
    query.mockResolvedValueOnce([
      result('skipped', { status: 'skipped' }),
      result('draft-new', { status: 'failed', draftRevision: 8 }),
      result('version', { draftRevision: null, version: 4 }),
      result('draft-old'),
    ]);
    const { items } = await service.list(scope);
    expect(items[0]).toMatchObject({
      activeRunId: null,
      lastDraftResult: {
        id: 'draft-new',
        status: 'failed',
        target: { kind: 'draft', draftRevision: 8 },
      },
      lastVersionResult: {
        id: 'version',
        target: { kind: 'version', version: 4 },
      },
    });
    expect(items[1]).toMatchObject({
      activeRunId: 'active',
      lastDraftResult: null,
      lastVersionResult: null,
    });
  });

  it('조회에는 skipped 도 싣는다', async () => {
    query.mockResolvedValue([result('skipped', { status: 'skipped' })]);
    const { results } = await service.get(scope, SCENARIO_ID);
    expect(results.map((item) => item.status)).toEqual(['skipped']);
  });
});

describe('요청 형식', () => {
  const pipe = new CustomValidationPipe();
  const rejects = (Dto: new () => object, value: unknown) =>
    expect(
      pipe.transform(value, { type: 'body', metatype: Dto }),
    ).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });

  it.each([
    ['빈 이름', { name: '' }],
    ['101자 이름', { name: '가'.repeat(101) }],
    ['NUL 이 든 이름', { name: 'a\0b' }],
    ['객체가 아닌 정의', { definition: [] }],
    ['모르는 필드', { revision: 1 }],
  ])('만들기에서 %s 을 거절한다', async (_, patch) => {
    await rejects(CreateSopScenarioDto, { name: '이름', definition, ...patch });
  });

  it('고치기는 expectedRevision 이 있어야 한다', async () => {
    await rejects(UpdateSopScenarioDto, { name: '이름' });
    await rejects(UpdateSopScenarioDto, { expectedRevision: 0 });
    await expect(
      pipe.transform(
        { expectedRevision: 1 },
        { type: 'body', metatype: UpdateSopScenarioDto },
      ),
    ).resolves.toEqual({ expectedRevision: 1 });
  });
});
