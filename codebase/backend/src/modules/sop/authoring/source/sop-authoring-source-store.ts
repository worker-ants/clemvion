import { Injectable } from '@nestjs/common';
import { RedisConnectionProvider } from '../../../../common/redis/redis-connection.provider';
import { SOP_AUTHORING_QUEUED_SECONDS } from '../sop-authoring.config';
import type { SopAuthoringSourceText } from '../sop-authoring.types';

const keyOf = (runId: string): string => `sop:authoring-source:${runId}`;

/**
 * 워커가 읽을 때까지 원문을 Redis 에 둔다. 근거: NERV `CLE-SOP-AUTHOR` 「작성 실행」.
 *
 * DB 와 큐 작업에는 원문을 싣지 않는다. 읽으면서 지우고, 아무도 읽지 않으면 30분 뒤에 사라진다.
 */
@Injectable()
export class SopAuthoringSourceStore {
  constructor(private readonly redis: RedisConnectionProvider) {}

  async put(
    runId: string,
    { text, pages }: SopAuthoringSourceText,
  ): Promise<void> {
    await this.redis
      .getClient()
      .set(
        keyOf(runId),
        JSON.stringify({ text, pages }),
        'EX',
        SOP_AUTHORING_QUEUED_SECONDS,
      );
  }

  /** 읽으면서 지운다. 없으면 null 이다. */
  async take(runId: string): Promise<SopAuthoringSourceText | null> {
    const stored = await this.redis.getClient().getdel(keyOf(runId));
    return stored === null
      ? null
      : (JSON.parse(stored) as SopAuthoringSourceText);
  }

  async drop(runId: string): Promise<void> {
    await this.redis.getClient().del(keyOf(runId));
  }
}
