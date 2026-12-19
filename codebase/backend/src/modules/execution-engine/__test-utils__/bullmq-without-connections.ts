/**
 * `jest.mock('bullmq', ...)` 팩토리가 쓰는 값. 다른 모듈을 import 하지 않는다(순환 import 를 피한다).
 */
/** BullMQ 의 Queue · QueueEvents · Worker 는 만들 때 Redis 에 연결한다. 연결하지 않는 가짜로 바꾼다. */
export function bullmqWithoutConnections(): Record<string, unknown> {
  const actual = jest.requireActual<Record<string, unknown>>('bullmq');
  class MockQueueBase {
    constructor(readonly name: string) {}
    on(): this {
      return this;
    }
    once(): this {
      return this;
    }
    async close(): Promise<void> {}
    async disconnect(): Promise<void> {}
    async waitUntilReady(): Promise<void> {}
  }
  return {
    ...actual,
    Queue: MockQueueBase,
    QueueEvents: MockQueueBase,
    Worker: MockQueueBase,
  };
}
