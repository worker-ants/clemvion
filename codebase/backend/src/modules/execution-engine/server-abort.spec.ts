import { ServerAbortReason, serverInterruptionOf } from './server-abort';
import {
  ExecutionTimeLimitError,
  ServerShutdownInterruptedError,
} from './workflow-errors';
import { EngineErrorCode, ErrorCode } from '../../nodes/core/error-codes';
import { SHUTDOWN_INTERRUPTED_EXECUTION_MESSAGE } from './shutdown/shutdown.constants';

describe('ServerAbortReason · serverInterruptionOf ([노드 취소] 규칙 23)', () => {
  it('이름이 AbortError 라 핸들러가 지금처럼 취소로 알아본다', () => {
    const reason = new ServerAbortReason(new ServerShutdownInterruptedError());
    expect(reason.name).toBe('AbortError');
    expect(reason).toBeInstanceOf(Error);
  });

  it.each([
    [
      'shutdown',
      new ServerShutdownInterruptedError(),
      EngineErrorCode.SERVER_INTERRUPTED,
    ],
    [
      'time_limit',
      new ExecutionTimeLimitError(10, 5),
      ErrorCode.EXECUTION_TIME_LIMIT_EXCEEDED,
    ],
  ] as const)(
    '생산자 %s 태그는 코드 %s 의 중단 에러를 싣는다',
    (producer, err, code) => {
      const reason = new ServerAbortReason(err);
      expect(reason.producer).toBe(producer);
      expect(reason.interruption.code).toBe(code);
      expect(reason.message).toBe(err.message);
    },
  );

  it('안전 종료 중단 에러는 일괄 UPDATE 와 같은 문구를 쓴다', () => {
    expect(new ServerShutdownInterruptedError().message).toBe(
      SHUTDOWN_INTERRUPTED_EXECUTION_MESSAGE,
    );
  });

  it('태그로 abort 된 신호만 중단 에러를 돌려준다', () => {
    expect(serverInterruptionOf(undefined)).toBeUndefined();
    const live = new AbortController();
    expect(serverInterruptionOf(live.signal)).toBeUndefined();
    const plain = new AbortController();
    plain.abort();
    expect(serverInterruptionOf(plain.signal)).toBeUndefined();
    const tagged = new AbortController();
    const err = new ExecutionTimeLimitError(10, 5);
    tagged.abort(new ServerAbortReason(err));
    expect(serverInterruptionOf(tagged.signal)).toBe(err);
  });
});
