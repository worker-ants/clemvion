import type { Repository } from 'typeorm';
import type { ProcedureBookVersion } from '../procedure-books/entities/procedure-book-version.entity';
import {
  SOP_GUIDE_EMBEDDINGS_CACHE_MAX_VECTOR_VALUES,
  SOP_GUIDE_EMBEDDINGS_CACHE_SIZE,
  SopGuideEmbeddings,
} from './sop-guide-embeddings';

function row(id: string, vectors: Record<string, number[]> = { g: [1, 0] }) {
  return {
    id,
    embeddingConfigId: `cfg-${id}`,
    embeddingModel: 'embed-small',
    guideEmbeddings: vectors,
  };
}

function setup(rows: Map<string, ReturnType<typeof row>> = new Map()) {
  const repo = {
    findOne: jest.fn(({ where }: { where: { id: string } }) =>
      Promise.resolve(rows.get(where.id) ?? row(where.id)),
    ),
  };
  const store = new SopGuideEmbeddings(
    repo as unknown as Repository<ProcedureBookVersion>,
  );
  return { store, repo };
}

describe('SopGuideEmbeddings', () => {
  it('reads only the guide embeddings and their configuration', async () => {
    const { store, repo } = setup();
    expect(await store.find('v-1')).toEqual({
      configId: 'cfg-v-1',
      model: 'embed-small',
      vectors: { g: [1, 0] },
    });
    expect(repo.findOne).toHaveBeenCalledWith({
      where: { id: 'v-1' },
      select: {
        id: true,
        embeddingConfigId: true,
        embeddingModel: true,
        guideEmbeddings: true,
      },
    });
  });

  it('returns null for a missing version and does not cache it', async () => {
    const { store, repo } = setup();
    repo.findOne.mockResolvedValueOnce(null as never);
    expect(await store.find('v-1')).toBeNull();
    expect(await store.find('v-1')).not.toBeNull();
    expect(repo.findOne).toHaveBeenCalledTimes(2);
  });

  it('caches a version by its ID', async () => {
    const { store, repo } = setup();
    await store.find('v-1');
    await store.find('v-1');
    expect(repo.findOne).toHaveBeenCalledTimes(1);
  });

  it('returns vectors that cannot be replaced or added', async () => {
    const { store } = setup();
    const set = await store.find('v-1');
    const vectors = set?.vectors as Record<string, number[]>;
    expect(() => {
      vectors.g = [0, 1];
    }).toThrow(TypeError);
    expect(() => {
      vectors.added = [0, 1];
    }).toThrow(TypeError);
    expect((await store.find('v-1'))?.vectors).toEqual({ g: [1, 0] });
  });

  it('propagates a read failure', async () => {
    const { store, repo } = setup();
    repo.findOne.mockRejectedValueOnce(new Error('db down') as never);
    await expect(store.find('v-1')).rejects.toThrow('db down');
  });

  it('drops the least recently used version past the entry limit', async () => {
    const { store, repo } = setup();
    for (let index = 0; index <= SOP_GUIDE_EMBEDDINGS_CACHE_SIZE; index += 1) {
      await store.find(`v-${index}`);
    }
    repo.findOne.mockClear();
    await store.find(`v-${SOP_GUIDE_EMBEDDINGS_CACHE_SIZE}`);
    expect(repo.findOne).not.toHaveBeenCalled();
    await store.find('v-0');
    expect(repo.findOne).toHaveBeenCalledTimes(1);
  });

  it('keeps a recently read version and drops the one read least recently', async () => {
    const { store, repo } = setup();
    for (let index = 0; index < SOP_GUIDE_EMBEDDINGS_CACHE_SIZE; index += 1) {
      await store.find(`v-${index}`);
    }
    await store.find('v-0');
    await store.find(`v-${SOP_GUIDE_EMBEDDINGS_CACHE_SIZE}`);
    repo.findOne.mockClear();
    await store.find('v-0');
    expect(repo.findOne).not.toHaveBeenCalled();
    await store.find('v-1');
    expect(repo.findOne).toHaveBeenCalledTimes(1);
  });

  it('counts a version read concurrently once toward the value total', async () => {
    const third = new Array<number>(
      Math.floor(SOP_GUIDE_EMBEDDINGS_CACHE_MAX_VECTOR_VALUES / 3) + 1,
    ).fill(0);
    const { store, repo } = setup(
      new Map([
        ['a', row('a', { g: third })],
        ['b', row('b', { g: third })],
      ]),
    );
    await Promise.all([store.find('a'), store.find('a')]);
    // 두 읽기가 모두 DB 까지 갔는지 본다. 한 번만 갔다면 이 테스트는 동시 읽기를 재현하지 못한 것이다.
    expect(repo.findOne).toHaveBeenCalledTimes(2);
    await store.find('b');
    repo.findOne.mockClear();
    // 두 번 센다면 합이 상한을 넘어 b 를 넣을 때 a 가 쫓겨난다.
    await store.find('a');
    await store.find('b');
    expect(repo.findOne).not.toHaveBeenCalled();
  });

  it('does not cache a version whose vectors alone pass the value limit', async () => {
    const huge = new Array<number>(
      SOP_GUIDE_EMBEDDINGS_CACHE_MAX_VECTOR_VALUES + 1,
    ).fill(0);
    const { store, repo } = setup(new Map([['big', row('big', { g: huge })]]));
    await store.find('big');
    await store.find('big');
    expect(repo.findOne).toHaveBeenCalledTimes(2);
  });

  it('drops older versions when the value total passes the limit', async () => {
    const half = new Array<number>(
      Math.floor(SOP_GUIDE_EMBEDDINGS_CACHE_MAX_VECTOR_VALUES / 2) + 1,
    ).fill(0);
    const { store, repo } = setup(
      new Map([
        ['a', row('a', { g: half })],
        ['b', row('b', { g: half })],
      ]),
    );
    await store.find('a');
    await store.find('b');
    repo.findOne.mockClear();
    await store.find('b');
    expect(repo.findOne).not.toHaveBeenCalled();
    await store.find('a');
    expect(repo.findOne).toHaveBeenCalledTimes(1);
  });
});
