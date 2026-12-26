/**
 * SOP 에이전트 노드의 `_retryState`. 정본은 NERV `CLE-NODE-SOP-EXEC` 「재시도」, `CLE-NODE-SOP-OUTPUT` 「Case: 에러」,
 * `CLE-EXEC-STATE-RETRY` 「`_retryState`」, `CLE-NODE-OUTPUT-FLOW` 의 보존 예외 절이다.
 *
 * 재시도할 수 있는 재개 턴 에러에서 턴 전 상태와 그 턴의 입력을 남긴다. 엔진의 `buildRetryReentryState` 가 이 값으로
 * 재개 상태를 다시 만들고(`prepareSopResumeState` 가 체크포인트를 읽는다) `lastUserMessage` 를 다시 보내 그 턴을 돌린다.
 * 승인 요청의 결정을 반영하던 턴이면 `lastUserMessage` 대신 `approval.approvalRequestId` 가 있고 엔진이 그 행을 다시 읽는다.
 *
 * 허용 목록으로 싣는다. 재개 체크포인트와 같은 SOP 필드에 대화 기록 · 턴 수 · 실패한 입력 · 만료 시각만 더한다. 실행 식별
 * 필드 · principal · 연결 맵 · 평가한 설정 · 자격 증명은 넣지 않는다. 재진입할 때 엔진이 실행 입력과 노드 설정에서 다시
 * 만든다.
 */
import {
  SOP_RUNNER_STATE_VERSION,
  serializeSopRunnerState,
} from '../../../modules/sop/runner';
import { truncateForErrorDetails } from '../../core/error-codes';
import type { ResumableMessageSource } from '../../core/node-handler.interface';
import { retryStateExpiresAt } from '../shared/retry-state-ttl';
import { CARRIED_OVER_FIELD } from '../../core/first-turn-input';
import { carriedMessageField } from '../shared/customer-message-carry';
import type { SopCheckpoint } from './sop-agent-checkpoint';
import type { SopChatMessage } from './sop-agent-state';

/**
 * 다시 돌릴 턴의 입력. 고객의 입력은 엔진이 넘긴 원문이고(카드 응답은 JSON 문자열) 승인 요청의 결정은 요청 ID 뿐이다. 결정의
 * 내용은 다시 돌릴 때 승인 요청 행에서 읽는다.
 */
export type SopFailedInput =
  | { message: string; source: Exclude<ResumableMessageSource, 'sop_approval'> }
  | { approvalRequestId: string };

/**
 * 턴 전 체크포인트 · 대화 기록과 실패한 입력으로 `_retryState` 를 만든다. 입력이 없으면(옛 호출) `lastUserMessage` 없이
 * 싣는다. 엔진은 그때 다시 보내지 않고 입력 대기로 돌아간다.
 */
export function buildSopRetryState(
  checkpoint: SopCheckpoint,
  messages: SopChatMessage[],
  failed: SopFailedInput | null,
): Record<string, unknown> {
  return {
    sopStateVersion: SOP_RUNNER_STATE_VERSION,
    state: serializeSopRunnerState(checkpoint.state),
    sessionId: checkpoint.sessionId,
    tokens: checkpoint.tokens,
    turnDebugHistory: checkpoint.turnDebugHistory,
    // 이어받은 첫 턴을 다시 돌릴 때도 고객 메시지를 대화 스레드에 다시 쌓지 않는다.
    ...(checkpoint[CARRIED_OVER_FIELD] ? { [CARRIED_OVER_FIELD]: true } : {}),
    ...carriedMessageField(checkpoint.carriedMessage),
    messages,
    turnCount: checkpoint.state.counters.turns,
    ...failedInputFields(failed),
    expiresAt: retryStateExpiresAt(),
  };
}

function failedInputFields(
  failed: SopFailedInput | null,
): Record<string, unknown> {
  if (!failed) return {};
  if ('approvalRequestId' in failed) {
    return { approval: { approvalRequestId: failed.approvalRequestId } };
  }
  return {
    // 노드 출력 규약의 보존 예외 절 — 500자에서 자른다. 카드 응답은 그보다 짧다.
    lastUserMessage: truncateForErrorDetails(failed.message) ?? failed.message,
    lastUserMessageSource: failed.source,
  };
}
