/**
 * BullMQ 의 Queue · QueueEvents · Worker 를 대신하는 가짜. 진짜는 만들 때 Redis 에 연결하는데 이 클래스는 연결하지 않는다.
 *
 * 모듈을 컴파일만 하는 시험에서 쓴다. 컴파일하면서 만드는 연결만 막고 다음 둘은 막지 못한다.
 * - `init()`: 시작 훅이 부르는 `upsertJobScheduler` 같은 메서드가 없고, 훅이 BullMQ 밖에서 여는 연결도 그대로 열린다.
 * - `FlowProducer`: 진짜 클래스가 그대로 남는다. 지금은 쓰는 모듈이 없다.
 */
export class ConnectionFreeBullmq {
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

/** `jest.mock('bullmq', ...)` 팩토리가 돌려줄 값. 순환 import 를 피하려고 이 파일은 다른 모듈을 import 하지 않는다. */
export function bullmqWithoutConnections(): Record<string, unknown> {
  return {
    ...jest.requireActual<Record<string, unknown>>('bullmq'),
    Queue: ConnectionFreeBullmq,
    QueueEvents: ConnectionFreeBullmq,
    Worker: ConnectionFreeBullmq,
  };
}
