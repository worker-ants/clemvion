/**
 * 턴 동안 추적 이벤트를 메모리에 모으는 수집기. 노드가 runner 의 추적 포트로 넘긴다.
 * 근거: NERV `CLE-SOP-EVAL-TRACE` 「저장 시점」(턴 중간에는 저장 · 발행하지 않고 턴 끝에 한 번 저장한다),
 * 「이벤트 종류와 필드」의 `node_end`.
 *
 * 턴 중간에는 아무 데도 쓰지 않는다. 턴이 끝나면 노드가 {@link SopTraceCollector.takeRows} 로 저장 행을 받아
 * 체크포인트 · 마지막 노드 출력 · 실패한 노드 실행과 같은 트랜잭션에서 넣는다. 저장이 실패하거나 실행이 먼저
 * 종결되면 그 행은 버린다. 크래시 재구동은 턴을 처음부터 다시 돌아 이벤트를 다시 만든다.
 */
import type { SopTraceEvent, SopTracePort } from '../runner/sop-runner.ports';
import { omitUndefined } from '../runner/sop-trace';
import { toStorableJson } from '../sop-storable-json';
import { redactSopTraceNames } from './sop-credential-name';
import { sanitizeSopTraceData } from './sop-trace-sanitize';
import type {
  SopTraceBufferedEvent,
  SopTraceEventInsert,
  SopTraceNodeEndData,
} from './sop-trace-event.types';

/** 저장 행에 다는 값. runner 이벤트에는 없고 노드가 안다. */
export interface SopTraceSaveContext {
  workspaceId: string;
  workflowId: string;
  /** 대화 ID. 노드가 첫 진입에서 만들어 체크포인트에 싣는다. */
  sessionId: string;
}

/** `node_end` 의 공통 필드. 대화 종료 명령처럼 runner 를 부르지 않은 턴에서도 노드가 채운다. */
export interface SopNodeEndInput {
  executionId: string;
  nodeId: string;
  nodeExecutionId: string;
  turnIndex: number;
  bookId: string;
  bookVersion: number;
  at: Date;
  data: SopTraceNodeEndData;
}

export class SopTraceCollector implements SopTracePort {
  private buffer: SopTraceBufferedEvent[] = [];

  /**
   * runner 가 단계마다 부른다. 저장할 수 있게 고친 사본을 버퍼 끝에 붙인다.
   * `data` 가 runner 상태의 배열 · 객체를 가리켜도 턴 뒤쪽의 변경이 이미 남긴 이벤트에 번지지 않는다.
   * 고객이 카드 응답에 아주 깊은 값을 보내면 `structuredClone` 은 던진다. {@link toStorableJson} 은 깊이 상한에서 멈춘다.
   */
  emit(event: SopTraceEvent): void {
    this.buffer.push({ ...event, data: storableData(event.data) });
  }

  /** 노드가 끝날 때 남긴다. 같은 턴의 runner 이벤트 뒤에 온다. */
  nodeEnd(input: SopNodeEndInput): void {
    this.buffer.push({
      type: 'node_end',
      executionId: input.executionId,
      nodeId: input.nodeId,
      nodeExecutionId: input.nodeExecutionId,
      turnIndex: input.turnIndex,
      caseId: null,
      bookId: input.bookId,
      bookVersion: input.bookVersion,
      at: input.at.toISOString(),
      data: storableData(omitUndefined(input.data)),
    });
  }

  /** 버퍼에 쌓인 이벤트. 순서가 저장 순서다. */
  get events(): readonly SopTraceBufferedEvent[] {
    return this.buffer;
  }

  /**
   * 버퍼를 저장 행으로 바꾸고 비운다. 행 순서는 버퍼 순서다.
   * `data` 는 저장하지 못하는 글자를 고치고 자격 증명을 가린 뒤 행 크기 상한(문자열 2,000자 · 배열 50개 · 16 KiB)을 건 값이다.
   * 절차집을 정하기 전의 이벤트가 있으면 던진다. runner 는 이벤트를 내기 전에 승인 버전을 정한다.
   * 던지면 버퍼는 그대로 남는다. 부른 쪽이 이어서 {@link SopTraceCollector.discard} 로 버리거나 처리한다.
   */
  takeRows(ctx: SopTraceSaveContext): SopTraceEventInsert[] {
    const events = this.buffer;
    const rows = events.map((event) => toRow(event, ctx));
    this.buffer = [];
    return rows;
  }

  /** 저장하지 않을 턴의 버퍼를 버린다. */
  discard(): void {
    this.buffer = [];
  }
}

function toRow(
  event: SopTraceBufferedEvent,
  ctx: SopTraceSaveContext,
): SopTraceEventInsert {
  if (event.bookId === null || event.bookVersion === null) {
    throw new Error(
      `SOP 추적 이벤트 ${event.type} 에 절차집 승인 버전이 없다 (turn ${event.turnIndex})`,
    );
  }
  return {
    workspaceId: ctx.workspaceId,
    workflowId: ctx.workflowId,
    executionId: event.executionId,
    nodeExecutionId: event.nodeExecutionId,
    nodeId: event.nodeId,
    sessionId: ctx.sessionId,
    turnIndex: event.turnIndex,
    caseId: event.caseId,
    bookId: event.bookId,
    bookVersion: event.bookVersion,
    type: event.type,
    data: sanitizeSopTraceData(redactSopTraceNames(event.type, event.data)),
    at: new Date(event.at),
  };
}

/**
 * 버퍼에 넣을 때 글자를 고치고 너무 깊은 값을 가린다. NUL 이 끼어 끊긴 자격 증명은 저장할 때의 가림 패턴에 걸리지 않고,
 * 아주 깊은 값은 뒤의 재귀 처리에서 던진다.
 */
const storableData = (data: unknown): Record<string, unknown> =>
  toStorableJson(data) as Record<string, unknown>;
