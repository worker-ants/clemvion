import { Execution, ExecutionStatus } from '../entities/execution.entity';

/**
 * 「마지막 턴을 재시도하는 중」 판정. 재시도 턴은 실행을 `failed` 로 둔 채 `finished_at` 을 비우고 시작하고, 턴이 끝나면
 * `finished_at` 을 다시 쓰거나 상태를 바꾼다. 엔진은 실행을 `failed` 로 바꿀 때마다 `finished_at` 을 함께 쓰므로 비어 있는
 * `failed` 실행은 재시도 턴이 도는 중이거나 그 도중에 서버가 멈춘 실행이다(CLE-EXEC-STATE-RETRY).
 *
 * 엔티티를 읽은 코드는 {@link isRetryingLastTurn} 을, 질의는 {@link retryingLastTurnSql} 을 쓴다. 두 식은 같은 뜻이어야 한다.
 */
export function isRetryingLastTurn(
  execution: Pick<Execution, 'status' | 'finishedAt'>,
): boolean {
  return (
    execution.status === ExecutionStatus.FAILED && execution.finishedAt == null
  );
}

/**
 * {@link isRetryingLastTurn} 의 SQL 조건. `alias` 는 `execution` 테이블의 별칭이고 SQL 에 그대로 들어간다. 요청에서 온
 * 값은 넘기지 않는다. 별칭이 없는 UPDATE 에서는 생략한다.
 */
export function retryingLastTurnSql(alias?: string): string {
  const prefix = alias ? `${alias}.` : '';
  return `(${prefix}status = '${ExecutionStatus.FAILED}' AND ${prefix}finished_at IS NULL)`;
}
