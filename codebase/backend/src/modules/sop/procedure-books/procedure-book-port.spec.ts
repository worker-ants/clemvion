import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  compileProcedureBook,
  createEmptyProcedureBookDefinition,
} from '../book';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import {
  PROCEDURE_BOOK_PORT_CACHE_MAX_VECTOR_VALUES,
  PROCEDURE_BOOK_PORT_CACHE_SIZE,
  ProcedureBookPortFactory,
} from './procedure-book-port';

const WS = '00000000-0000-4000-8000-000000000001';
const BOOK = '00000000-0000-4000-8000-0000000000b1';
const CONFIG = '00000000-0000-4000-8000-0000000000c1';

function versionId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

/** 체인 끝(`terminal`)만 값을 돌려주고 나머지 호출은 자기 자신을 돌려주는 쿼리 빌더 대역. 호출 기록은 `calls` 에 남는다. */
function queryBuilderMock(terminal: Record<string, unknown>) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const qb: Record<string, unknown> = new Proxy(
    {},
    {
      get(_target, prop: string) {
        if (prop === 'calls') return calls;
        if (prop === 'then') return undefined;
        return (...args: unknown[]) => {
          calls.push({ method: prop, args });
          if (prop in terminal) return Promise.resolve(terminal[prop]);
          return qb;
        };
      },
    },
  );
  return qb as Record<string, unknown> & {
    calls: Array<{ method: string; args: unknown[] }>;
  };
}

/** 길이만 큰 희소 배열. 캐시는 벡터 값 개수를 `length` 로 세므로 실제 메모리를 쓰지 않고 크기를 흉내 낸다. */
function sizedVector(length: number): number[] {
  return new Array<number>(length);
}

function makeRow(version: number): Partial<ProcedureBookVersion> {
  return {
    id: versionId(version),
    procedureBookId: BOOK,
    version,
    compiled: compileProcedureBook(createEmptyProcedureBookDefinition()),
    embeddingConfigId: CONFIG,
    embeddingModel: 'embed-1',
    conceptEmbeddings: { refund: [version, 1] },
    procedureEmbeddings: { refund_start: [version, 2] },
  };
}

describe('ProcedureBookPortFactory (REQ-SOPBOOK-025)', () => {
  let factory: ProcedureBookPortFactory;
  let heads: ReturnType<typeof queryBuilderMock>[];
  let head: { id: string; version: number } | undefined;
  let versionRepo: { createQueryBuilder: jest.Mock; findOne: jest.Mock };

  beforeEach(async () => {
    heads = [];
    head = { id: versionId(2), version: 2 };
    versionRepo = {
      createQueryBuilder: jest.fn(() => {
        const qb = queryBuilderMock({ getRawOne: head });
        heads.push(qb);
        return qb;
      }),
      findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
        const n = Number(where.id.slice(-12));
        return makeRow(n);
      }),
    };
    const module = await Test.createTestingModule({
      providers: [
        ProcedureBookPortFactory,
        {
          provide: getRepositoryToken(ProcedureBookVersion),
          useValue: versionRepo,
        },
      ],
    }).compile();
    factory = module.get(ProcedureBookPortFactory);
  });

  it('최신 승인 버전과 그 버전 ID, 컴파일 결과, 개념 · 진입 절차 벡터를 준다', async () => {
    const version = await factory.forBook(WS, BOOK).latest();

    expect(version).toEqual({
      bookId: BOOK,
      versionId: versionId(2),
      version: 2,
      book: compileProcedureBook(createEmptyProcedureBookDefinition()),
      embeddings: {
        configId: CONFIG,
        model: 'embed-1',
        concepts: { refund: [2, 1] },
        entryProcedures: { refund_start: [2, 2] },
      },
    });
  });

  it('워크스페이스로 거르고 가장 큰 번호 하나를 고른다', async () => {
    await factory.forBook(WS, BOOK).latest();

    const calls = heads[0].calls;
    expect(calls).toContainEqual({
      method: 'where',
      args: ['v.procedure_book_id = :bookId', { bookId: BOOK }],
    });
    expect(calls).toContainEqual({
      method: 'andWhere',
      args: ['pb.workspace_id = :workspaceId', { workspaceId: WS }],
    });
    expect(calls).toContainEqual({
      method: 'orderBy',
      args: ['v.version', 'DESC'],
    });
    expect(calls).toContainEqual({ method: 'limit', args: [1] });
    expect(calls.map((c) => c.method)).not.toContain('getOne');
  });

  it('승인 버전 행에서 정의 원본과 안내 문서 벡터는 읽지 않는다', async () => {
    await factory.forBook(WS, BOOK).latest();

    const select = versionRepo.findOne.mock.calls[0][0].select as Record<
      string,
      boolean
    >;
    expect(select).not.toHaveProperty('definition');
    expect(select).not.toHaveProperty('guideEmbeddings');
  });

  it('승인 버전이 없거나 다른 워크스페이스의 절차집이면 null', async () => {
    head = undefined;

    await expect(factory.forBook(WS, BOOK).latest()).resolves.toBeNull();
    expect(versionRepo.findOne).not.toHaveBeenCalled();
  });

  it('byVersion 은 그 번호로 거른다', async () => {
    head = { id: versionId(1), version: 1 };

    const version = await factory.forBook(WS, BOOK).byVersion(1);

    expect(version?.version).toBe(1);
    expect(heads[0].calls).toContainEqual({
      method: 'andWhere',
      args: ['v.version = :version', { version: 1 }],
    });
  });

  it('같은 버전은 본문을 다시 읽지 않지만 최신이 무엇인지는 부를 때마다 읽는다', async () => {
    const port = factory.forBook(WS, BOOK);
    const first = await port.latest();
    const second = await port.latest();

    expect(second).toBe(first);
    expect(versionRepo.findOne).toHaveBeenCalledTimes(1);
    expect(versionRepo.createQueryBuilder).toHaveBeenCalledTimes(2);

    // 새 버전을 승인하면 다음 읽기부터 그 버전을 준다
    head = { id: versionId(3), version: 3 };
    const third = await port.latest();
    expect(third?.version).toBe(3);
    expect(versionRepo.findOne).toHaveBeenCalledTimes(2);
  });

  it('최신 ID 를 읽은 뒤 행이 사라졌으면 null 이고 캐시에 넣지 않는다', async () => {
    versionRepo.findOne.mockResolvedValueOnce(null);

    await expect(factory.forBook(WS, BOOK).latest()).resolves.toBeNull();
    await factory.forBook(WS, BOOK).latest();
    expect(versionRepo.findOne).toHaveBeenCalledTimes(2);
  });

  it(`캐시는 ${PROCEDURE_BOOK_PORT_CACHE_SIZE} 개까지이고 가장 오래 쓰지 않은 버전부터 버린다`, async () => {
    const port = factory.forBook(WS, BOOK);
    for (let n = 1; n <= PROCEDURE_BOOK_PORT_CACHE_SIZE; n += 1) {
      head = { id: versionId(n), version: n };
      await port.latest();
    }
    // 1번을 다시 써서 가장 최근으로 올린다. 그러면 다음에 넘칠 때 2번이 빠진다.
    head = { id: versionId(1), version: 1 };
    await port.latest();
    head = {
      id: versionId(PROCEDURE_BOOK_PORT_CACHE_SIZE + 1),
      version: PROCEDURE_BOOK_PORT_CACHE_SIZE + 1,
    };
    await port.latest();
    expect(versionRepo.findOne).toHaveBeenCalledTimes(
      PROCEDURE_BOOK_PORT_CACHE_SIZE + 1,
    );

    head = { id: versionId(1), version: 1 };
    await port.latest();
    expect(versionRepo.findOne).toHaveBeenCalledTimes(
      PROCEDURE_BOOK_PORT_CACHE_SIZE + 1,
    );
    head = { id: versionId(2), version: 2 };
    await port.latest();
    expect(versionRepo.findOne).toHaveBeenCalledTimes(
      PROCEDURE_BOOK_PORT_CACHE_SIZE + 2,
    );
  });

  it('벡터 값 개수가 혼자 상한을 넘는 버전은 돌려주지만 캐시에 넣지 않고 다른 버전도 밀어내지 않는다', async () => {
    versionRepo.findOne.mockImplementation(
      async ({ where }: { where: { id: string } }) => {
        const n = Number(where.id.slice(-12));
        const row = makeRow(n);
        if (n === 2) {
          row.conceptEmbeddings = {
            refund: sizedVector(
              PROCEDURE_BOOK_PORT_CACHE_MAX_VECTOR_VALUES + 1,
            ),
          };
        }
        return row;
      },
    );
    const port = factory.forBook(WS, BOOK);

    head = { id: versionId(1), version: 1 };
    await port.latest();
    head = { id: versionId(2), version: 2 };
    await expect(port.latest()).resolves.toMatchObject({ version: 2 });
    await expect(port.latest()).resolves.toMatchObject({ version: 2 });
    expect(versionRepo.findOne).toHaveBeenCalledTimes(3);

    head = { id: versionId(1), version: 1 };
    await port.latest();
    expect(versionRepo.findOne).toHaveBeenCalledTimes(3);
  });

  it('벡터 값 개수의 합이 상한을 넘으면 항목 수와 상관없이 가장 오래 쓰지 않은 버전부터 버린다', async () => {
    const half =
      Math.floor(PROCEDURE_BOOK_PORT_CACHE_MAX_VECTOR_VALUES / 2) + 1;
    versionRepo.findOne.mockImplementation(
      async ({ where }: { where: { id: string } }) => {
        const row = makeRow(Number(where.id.slice(-12)));
        row.procedureEmbeddings = { refund_start: sizedVector(half) };
        return row;
      },
    );
    const port = factory.forBook(WS, BOOK);

    head = { id: versionId(1), version: 1 };
    await port.latest();
    head = { id: versionId(2), version: 2 };
    await port.latest();
    await port.latest();
    expect(versionRepo.findOne).toHaveBeenCalledTimes(2);

    head = { id: versionId(1), version: 1 };
    await port.latest();
    expect(versionRepo.findOne).toHaveBeenCalledTimes(3);
  });

  it('같은 버전을 동시에 읽어 두 번 넣어도 벡터 값 개수를 두 번 세지 않는다', async () => {
    // 한 버전이 상한의 40% 다. 두 번 세면 다음 버전을 넣을 때 120% 가 되어 앞 버전이 빠진다.
    const share = Math.floor(PROCEDURE_BOOK_PORT_CACHE_MAX_VECTOR_VALUES * 0.4);
    versionRepo.findOne.mockImplementation(
      async ({ where }: { where: { id: string } }) => {
        const row = makeRow(Number(where.id.slice(-12)));
        row.conceptEmbeddings = { refund: sizedVector(share) };
        row.procedureEmbeddings = {};
        return row;
      },
    );
    const port = factory.forBook(WS, BOOK);

    head = { id: versionId(1), version: 1 };
    await Promise.all([port.latest(), port.latest()]);
    expect(versionRepo.findOne).toHaveBeenCalledTimes(2);
    head = { id: versionId(2), version: 2 };
    await port.latest();
    expect(versionRepo.findOne).toHaveBeenCalledTimes(3);

    head = { id: versionId(1), version: 1 };
    await port.latest();
    expect(versionRepo.findOne).toHaveBeenCalledTimes(3);
  });
});
