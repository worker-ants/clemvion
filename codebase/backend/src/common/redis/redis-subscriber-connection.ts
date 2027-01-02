import type { Redis, RedisOptions } from 'ioredis';

export interface RedisSubscriberHandlers {
  /** 연결 오류. 재연결은 ioredis 가 한다. */
  onError(error: Error): void;
  onMessage?(channel: string, message: string): void;
  /** 연결이 준비될 때마다(첫 연결 포함) 부른다. */
  onReady?(connection: Redis): void;
}

/**
 * 공유 Redis 연결에서 복제한 구독 전용 연결의 수명을 맡는다. 구독을 시작한 연결로는 일반 명령을 보낼 수 없어서
 * 공유 연결과 나눈다.
 *
 * 연결을 열고 닫는 것만 공통이다. 어떤 채널을 언제 (다시) 구독하는지, 실패를 어떻게 기록하는지는 쓰는 쪽이
 * 정한다. fail-open 카운터도 쓰는 쪽에서 센다(라벨 쌍 가드가 같은 파일의 호출부를 읽는다).
 */
export class RedisSubscriberConnection {
  private connection: Redis | null = null;

  /** 열린 연결. 열기 전이거나 닫은 뒤면 `null` 이다. */
  get current(): Redis | null {
    return this.connection;
  }

  /**
   * 연결을 복제하고 handler 를 단다. `lazyConnect` 를 이어받아 실제 연결은 첫 구독 명령이 연다. 그래서 handler 는
   * 늘 연결보다 먼저 달리고, 연결 단계의 오류가 처리되지 않은 `'error'` 이벤트로 프로세스를 끝내지 않는다.
   *
   * 한 번만 부른다. 다시 부르면 앞 연결을 닫지 않고 새 연결로 덮어쓴다.
   */
  open(
    base: Redis,
    handlers: RedisSubscriberHandlers,
    options?: Partial<RedisOptions>,
  ): Redis {
    const connection = options ? base.duplicate(options) : base.duplicate();
    connection.on('error', (error: Error) => handlers.onError(error));
    if (handlers.onMessage) {
      connection.on('message', (channel: string, message: string) =>
        handlers.onMessage?.(channel, message),
      );
    }
    if (handlers.onReady) {
      connection.on('ready', () => handlers.onReady?.(connection));
    }
    this.connection = connection;
    return connection;
  }

  /** 연결을 닫는다. 닫기 실패는 종료를 막지 않는다. */
  async close(): Promise<void> {
    const connection = this.connection;
    this.connection = null;
    if (connection) await connection.quit().catch(() => undefined);
  }
}
