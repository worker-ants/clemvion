import { EventEmitter } from 'node:events';
import type { Redis } from 'ioredis';

import { RedisSubscriberConnection } from './redis-subscriber-connection';

class FakeConnection extends EventEmitter {
  quit = jest.fn().mockResolvedValue('OK');
}

function setup() {
  const copy = new FakeConnection();
  const duplicate = jest.fn().mockReturnValue(copy);
  return {
    base: { duplicate } as unknown as Redis,
    copy,
    duplicate,
    subscriber: new RedisSubscriberConnection(),
  };
}

describe('RedisSubscriberConnection', () => {
  it('공유 연결을 복제해 이벤트를 handler 에 넘긴다', () => {
    const { base, copy, duplicate, subscriber } = setup();
    const handlers = {
      onError: jest.fn(),
      onMessage: jest.fn(),
      onReady: jest.fn(),
    };
    const opened = subscriber.open(base, handlers, { connectionName: 'sub' });

    expect(duplicate).toHaveBeenCalledWith({ connectionName: 'sub' });
    expect(opened).toBe(copy);
    expect(subscriber.current).toBe(copy);

    const error = new Error('down');
    copy.emit('error', error);
    copy.emit('message', 'ch', 'payload');
    copy.emit('ready');
    copy.emit('ready');
    expect(handlers.onError).toHaveBeenCalledWith(error);
    expect(handlers.onMessage).toHaveBeenCalledWith('ch', 'payload');
    expect(handlers.onReady).toHaveBeenCalledTimes(2);
  });

  it('닫으면 연결을 끊고 다시 닫아도 아무 일도 하지 않는다', async () => {
    const { base, copy, subscriber } = setup();
    subscriber.open(base, { onError: jest.fn() });
    copy.quit.mockRejectedValue(new Error('already closed'));

    await expect(subscriber.close()).resolves.toBeUndefined();
    await subscriber.close();
    expect(copy.quit).toHaveBeenCalledTimes(1);
    expect(subscriber.current).toBeNull();
  });

  it('열지 않았으면 닫을 것이 없다', async () => {
    await expect(
      new RedisSubscriberConnection().close(),
    ).resolves.toBeUndefined();
  });
});
