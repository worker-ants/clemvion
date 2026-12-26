import type { RedisConnectionProvider } from '../../../../common/redis/redis-connection.provider';
import { SopAuthoringSourceStore } from './sop-authoring-source-store';

const KEY = 'sop:authoring-source:run-1';
const client = { set: jest.fn(), getdel: jest.fn(), del: jest.fn() };
const store = new SopAuthoringSourceStore({
  getClient: () => client,
} as unknown as RedisConnectionProvider);

beforeEach(() => jest.resetAllMocks());

describe('원문 보관 (REQ-SOPAUTHOR-003)', () => {
  it('글과 쪽 자리만 30분 동안 둔다', async () => {
    const source = {
      kind: 'pdf',
      name: '규정.pdf',
      chars: 2,
      text: '환불',
      pages: [{ page: 1, start: 0 }],
    };
    await store.put('run-1', source);
    expect(client.set).toHaveBeenCalledTimes(1);
    const [key, value, ...expiry] = client.set.mock.calls[0] as string[];
    expect(key).toBe(KEY);
    expect(JSON.parse(value)).toEqual({
      text: '환불',
      pages: [{ page: 1, start: 0 }],
    });
    expect(expiry).toEqual(['EX', 1800]);
  });

  it('읽으면서 지우고 없으면 null 이다', async () => {
    client.getdel.mockResolvedValueOnce('{"text":"환불","pages":[]}');
    await expect(store.take('run-1')).resolves.toEqual({
      text: '환불',
      pages: [],
    });
    expect(client.getdel).toHaveBeenCalledWith(KEY);
    client.getdel.mockResolvedValueOnce(null);
    await expect(store.take('run-1')).resolves.toBeNull();
  });

  it('쓰지 않을 원문을 지운다', async () => {
    await store.drop('run-1');
    expect(client.del).toHaveBeenCalledWith(KEY);
  });
});
