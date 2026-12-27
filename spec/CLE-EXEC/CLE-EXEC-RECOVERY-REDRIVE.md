---
id: "CLE-EXEC-RECOVERY-REDRIVE"
title: "장애 복구와 안전 종료 — 크래시 재구동과 부팅 복구 스캔"
type: "design"
version: 13
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC-RECOVERY"
ancestors: ["CLE-VISION", "CLE-EXEC", "CLE-EXEC-RECOVERY"]
area: "CLE-EXEC"
content_hash: "136952aec1d052269b0fc7fa749b28aebb574b1fb1c80b9680d9f524a66b129e"
read_as: "approved_fallback"
task: "CLE-T-ZD6VKJ"
source_paths: []
mirror_sha256: "e8c0901c812489b0c624164bcb8435b0cb12a592dc9b44eece38f4ceb63588c5"
etag: "sha256-810ddd88014d0e9d4b4f9137bef02c4e0d6d8167fab9f6514a620026abf2d7ce"
---
## 개요

이 문서는 [장애 복구와 안전 종료](CLE-EXEC-RECOVERY.md) 의 하위 문서로 실행 중(`running`)이던 세그먼트의 크래시 재구동과 부팅 복구 스캔을 정한다. 재구동의 두 트리거(운영 중 stalled 재배달, 부팅 복구 스캔), 부팅 복구 스캔의 다섯 단계, 그 결정 근거를 다룬다. 끝난 실행에 남은 상태를 닫는 두 단계의 규칙은 [끝난 실행에 남은 상태 정리](CLE-EXEC-RECOVERY-LEFTOVER.md) 에 있다. 재구동이 거치는 rehydration 과 멱등성 계약은 [체크포인트와 rehydration](CLE-EXEC-RECOVERY-REHYDRATE.md) 이 정한다.

## 크래시 재구동

크래시한 세그먼트는 두 트리거로 재구동한다. 둘 다 구현됐다.

### 운영 중 stalled 재배달

- 시작 큐(`execution-run`) 설정은 `maxStalledCount: 1`, `stalledInterval: 30초` 다.
- 워커가 크래시하면 작업이 stall 된다. BullMQ 가 **같은 jobId 로 1회** 다른 워커에 자동 재배달한다.
- 작업을 받은 워커의 `runExecutionFromQueue` 는 실행이 이미 `running` 인 것을 보고 `running` 분기로 들어간다. `recordRunningSegmentStart` 와 `redriveStuckExecution` 으로 [case B](CLE-EXEC-RECOVERY-REHYDRATE.md#두-진입-경우) 재구동을 한다. 끝난 노드의 결과는 그 행에서 복원하므로 같은 노드를 두 번 돌리지 않는다([호출별 복원](CLE-EXEC-RECOVERY-RESTORE.md)).
- 검출 대상은 세그먼트 작업(`execution-run` / `execution-continuation`)뿐이다.
- 재배달을 소진하면 `onFailed → finalizeStalledExhausted` 가 `status='running'` 조건으로 실행을 `failed` + `error.code='WORKER_HEARTBEAT_TIMEOUT'` 으로 마감한다.
- **이 마감은 단일 트랜잭션이다(2026-08-15).** 실행을 `failed` 로 쓰는 UPDATE 와 자식 `running` 노드 실행을 함께 마감하는 cascade UPDATE 를 `dataSource.transaction` 하나로 묶는다. 이벤트는 커밋 뒤에 발행한다. [Background 본문의 행](CLE-EXEC-RECOVERY-RESTORE.md#background-본문의-행)은 이 마감에서 뺀다.
- 관측은 시작 큐 DLQ 모니터(`ExecutionRunDlqMonitorService`)가 한다. 설정은 [비동기 큐와 Redis 키 목록](../CLE-PLAT/CLE-PLAT-QUEUE.md) 에 있다.

### 부팅 복구 스캔으로 재구동

- 서버가 뜰 때 `recoverStuckExecutions()` 가 `status='running' AND started_at < now() - STUCK_RECOVERY_STALE_MS(30분)` 인 실행을 찾는다.
- 일괄 `failed` 로 표시하지 않는다. 행마다 **원자 re-claim** 을 한다. `UPDATE … SET started_at=now() WHERE status='running' AND started_at < :threshold AND caller_node_execution_id IS NULL RETURNING` 에서 affected=1 인 인스턴스만 그 실행을 맡는다. 마지막 조건은 부른 쪽이 기다리던 자식 실행을 뺀다. 이런 실행은 [따로 닫는다](CLE-EXEC-AWAIT.md#버려진-자식-실행).
- 가진 실행을 case B 로 재구동한다. rehydrate 한 뒤 [다음에 실행할 노드](CLE-EXEC-RECOVERY-RESTORE.md#이어서-실행할-노드)부터 진행한다.
- **[stalled 재배달](#운영-중-stalled-자동-재배달은-한-번만)을 켠 뒤에도 은퇴하지 않고 함께 둔다.** stalled 재배달은 stall 된 작업이 있을 때만 동작한다. 전체 재시작(모든 워커가 동시에 내려감), Redis 비영속(작업 자체 소실), 작업 유실은 stall 된 작업이 없어 이 스캔이 맡는다.

### heartbeat 채널을 두지 않는다

워커가 5초마다 신호를 보내고 중앙에서 검사하는 heartbeat 채널은 **만들지 않는다.** 워커 크래시는 곧 세그먼트 작업의 stall 이고 BullMQ 내장 stalled 검출이 같은 일을 한다. 근거는 [Rationale](#워커-크래시-복구를-stalled-재배달로-일원화) 에 있다.

### 경계와 마감

| 항목 | 동작 |
| --- | --- |
| 입력 대기 | 대상이 아니다. 큐 작업이 없으므로 stall, 재발행, 만료 어디에도 걸리지 않는다. 기한 없이 park 한다. |
| 재구동 자체가 불가 | 실행을 다시 세울 체크포인트(노드 실행 출력 · 중첩 재개의 호출 스택)가 없거나 손상됐으면 `RESUME_CHECKPOINT_MISSING` 으로 끝낸다([rehydration 실패](CLE-EXEC-RECOVERY-REHYDRATE.md#rehydration-실패)). |
| 재개 턴 중 크래시한 멀티턴 AI 노드 | 옛 행 출력이 AI 대화 재개 스냅샷이고 `_resumeCheckpoint` 가 온전하면 새 행이 처리 중이던 턴을 다시 돈다. 스냅샷이나 `_resumeCheckpoint` 가 없거나 손상됐거나 미래 버전일 때, 재개 스냅샷 행이 정확히 하나가 아닐 때, 새 행에 스냅샷이 다시 저장되기 전에 또 크래시했을 때는 실행을 실패로 끝내지 않고 그 노드만 처음부터 다시 실행한다. 규칙은 [크래시 재구동에서 처리 중이던 턴을 다시 돌린다](CLE-EXEC-STATE-RESUME.md#크래시-재구동에서-처리-중이던-턴을-다시-돌린다) 에 있다. |
| 계속 실패하는 poison 세그먼트 | 부팅 트리거는 부팅마다 최대 1회라 저절로 속도가 제한된다. 운영 중 stalled 트리거는 `maxStalledCount:1` 이라 1회 재배달 뒤 `WORKER_HEARTBEAT_TIMEOUT` 으로 DLQ 에 간다. 누적되면 실행 시간 한도 초과(`EXECUTION_TIME_LIMIT_EXCEEDED`)가 2차 경계로 작동한다. 이 2차 경계는 best-effort 다(시간이 덜 세어질 수 있다, [안전 종료와 영속 재개 큐](CLE-EXEC-RECOVERY-SHUTDOWN.md#rationale) 참조). |
| stalled 재배달 소진 | `onFailed → finalizeStalledExhausted` 가 `status='running'` 조건부로 실행을 `failed` + `WORKER_HEARTBEAT_TIMEOUT` 으로 마감한다. 부팅 재구동은 이 코드를 쓰지 않는다. |

### 남은 zombie race

정상 크래시는 BullMQ lock 만료 기반 재배달로 막힌다. 원래 워커가 lock 만료 뒤 되살아나는 zombie(hang 이나 네트워크 단절 뒤 부활)는 완전히 배제되지 않는다. 그러면 stale 판정 때문에 한 실행의 세그먼트 두 개가 동시에 돌 수 있다. 피해 범위는 다음으로 묶인다.

- 부팅 트리거는 부팅마다 1회, 운영 중 stalled 는 `maxStalledCount:1` 이라 어느 쪽도 빠르게 반복 재구동하지 않는다.
- stale 임계가 30분이라 짧은 hang 은 부팅 스캔 대상이 아니다.
- 재구동은 시작할 때 노드 실행 행을 읽어 그때까지 끝난 노드를 다시 실행하지 않는다.

이 노출은 예전의 실패 처리 방식에도 똑같이 있었으므로 새 회귀가 아니다. 완전한 차단은 세그먼트 시작 시각이나 소유자 토큰을 영속하는 후속 작업에 달려 있다.

## 부팅 복구 스캔

부팅 복구 스캔(`recoverStuckExecutions`)은 `onApplicationBootstrap` 에서 한 번 돈다. 여러 인스턴스가 함께 뜰 때 다른 인스턴스가 정상 처리 중인 실행을 잘못 건드리지 않도록 보수적으로 막는다.

- **분산 lock**: `redis SET 'exec:recover:lock' <hostname:uuid-token> EX 60 NX`. TTL 은 60초다. lock 을 못 잡은 인스턴스는 건너뛴다. 컨테이너끼리 PID 가 겹쳐도 `hostname + UUID` 로 주인을 가린다. 키 목록에서의 등재는 [비동기 큐와 Redis 키 목록](../CLE-PLAT/CLE-PLAT-QUEUE.md) 에 있다.
- **명시적 해제**: 작업이 끝나면 주인을 확인하는 Lua script 로 lock 을 바로 푼다. TTL 만료를 기다리지 않고 다음 인스턴스가 처리할 수 있다. 주인이 다르면(이미 만료돼 다른 인스턴스가 잡은 lock) 절대 지우지 않는다.
- **두 겹의 보호**: 전역 부팅 lock 은 스캔이 동시에 시작되는 것을 막는다. 행 단위 `started_at` 조건부 re-claim 은 그 안의 추가 방어다. 늦은 부팅 스캔이나 lock 만료 경합으로 스캔이 겹쳐도 한 행이 두 번 재구동되지 않는다. 두 장치는 층이 달라 함께 둔다.

lock 을 잡은 인스턴스는 다섯 단계를 차례로 돈다.

- (a) 오래 멈춘 `running` 실행을 행 단위로 re-claim 한다.
- (b) re-claim 한 실행을 case B 로 재구동한다. 재구동은 기다리지 않고 띄워 둔다(fire-and-forget).
- (c) 작업을 잃은 대기 중 실행을 취소한다(`recoverOrphanPendingExecutions`).
- (d) 종결된 실행 아래 `running` 으로 남은 노드 실행 행을 닫는다(`closeOrphanRunningNodeExecutions`). 규칙은 [종결된 실행 아래 남은 노드 실행 행](#종결된-실행-아래-남은-노드-실행-행) 에 있다.
- (e) 재시도 턴이 도는 중에 멈춘 실행을 닫는다(`closeInterruptedRetryExecutions`). 규칙은 [멈춘 재시도 턴의 실행](#멈춘-재시도-턴의-실행) 에 있다.

| 상태 | 임계 | 기준 컬럼 | 처리 |
| --- | --- | --- | --- |
| `running` | `STUCK_RECOVERY_STALE_MS`(30분) | `started_at` | row 단위 re-claim 뒤 case B 재구동. 부분 완료 노드라는 진행 흔적이 있다. |
| `pending`(작업을 잃은 것) | `EXECUTION_QUEUE_WAIT_TIMEOUT_MS`(5분) | `queued_at` | 부른 쪽이 기다리던 [자식 실행](CLE-EXEC-AWAIT.md#버려진-자식-실행)은 뺀다. `recoverOrphanPendingExecutions` 가 `markQueueWaitTimeout`(조건부 UPDATE `WHERE status='pending'`)으로 `cancelled` 마감. `error.code='EXECUTION_QUEUE_WAIT_TIMEOUT'`, `cancelledBy='timeout'`, `releaseExecutionRouting`. 작업을 가져갈 때의 큐 대기 한도 처리와 같다. |
| 노드 실행 `running`(실행은 종결) | `STUCK_RECOVERY_STALE_MS`(30분) | 노드 실행 `started_at` | `closeOrphanRunningNodeExecutions` 가 노드 실행 행을 `failed` 로 닫는다. 실행 상태는 바꾸지 않는다. Background 본문 행은 뺀다. |
| `failed` 이고 `finished_at` 이 빔 | `STUCK_RECOVERY_STALE_MS`(30분) | 노드 실행 `started_at` | `closeInterruptedRetryExecutions` 가 종료 시각과 에러를 채운다. 상태는 `failed` 그대로다. |
| `waiting_for_input` | 없음 | 없음 | 무시한다. 기한 없이 보존하고 입력이 오면 rehydration 으로 재개한다. |

- 작업을 잃은 대기 중 실행은 동시 실행 제한에 걸려 지연 재발행된 작업이 Redis 비영속이나 eviction 으로 사라진 경우다. 큐 대기 한도는 작업을 가져갈 때만 검사하므로 이런 실행은 그 검사를 받지 못한다. 규칙 전체는 [큐 워커와 동시 실행 제한](CLE-EXEC-WORKER.md) 의 동시 실행 제한 절에 있다.
- `queued_at IS NULL`(V104 이전 행)은 저절로 빠진다.
- 스캔 시점에 아직 한도 안쪽인 작업 없는 대기 중 실행은 다음 부팅 스캔에서 회수한다.
- 동시에 소비자가 그 실행을 `running` 으로 들이거나 취소해도 affected=0 으로 끝나 결과가 같다. `pending → running` 과 `pending → cancelled` 는 서로 배타적인 전이라 두 번 처리되지 않는다.
- 공개 웹채팅 위젯의 익명 토큰 영구 만료로 생긴 입력 대기 실행의 회수는 이 스캔이 아니라 EIA 계층의 반복 sweep 이 맡는다. 규칙은 [External Interaction API](../CLE-IX/CLE-EIA.md) 의 EIA-RL-07 에 있다. 기한 없는 보존이 지키는 정상 대기(입력이 실제로 올 실행)는 바뀌지 않는다.

### 종결된 실행 아래 남은 노드 실행 행

스캔의 (d) 단계다. 실행이 이미 끝났는데 노드 실행 행만 `running` 으로 남은 경우를 닫는다. 대상 · 제외 · 처리 규칙은 [끝난 실행에 남은 상태 정리](CLE-EXEC-RECOVERY-LEFTOVER.md#종결된-실행-아래-남은-노드-실행-행) 에 있다.

### 멈춘 재시도 턴의 실행

스캔의 (e) 단계다. 마지막 턴 재시도가 도는 중에 서버가 멈춰 `failed` 이면서 종료 시각이 없는 실행을 닫는다. 규칙은 [끝난 실행에 남은 상태 정리](CLE-EXEC-RECOVERY-LEFTOVER.md#멈춘-재시도-턴의-실행) 에 있다.

## Rationale

### 워커 크래시 복구를 stalled 재배달로 일원화

결정일: 2026-06-04

별도 heartbeat 채널(워커 5초 emit + 중앙 검사)을 **포기하고 BullMQ 내장 stalled 검출로 일원화**한다. 옛 초안의 "heartbeat 미응답으로 판정" 전제는 폐기했다. 세그먼트가 이미 BullMQ 작업이므로 워커 크래시는 곧 작업 stall 이다. BullMQ stalled 검출이 그 작업을 다른 워커에 다시 배달하고 그 워커가 rehydration 으로 세그먼트를 이어 간다. 별도 heartbeat 발신·검사 인프라는 이 메커니즘과 **기능이 겹쳐** YAGNI 다.

- stalled 재배달은 **세그먼트 작업에만** 걸린다. 입력 대기는 작업이 없으므로 stall, 재발행, 만료에 걸리지 않고 기한 없이 park 한다.
- 절대 시간 방식은 (a) 정상적으로 오래 도는 실행을 일찍 실패시키는 오탐과 (b) 입력 대기 실행을 일괄 종결하는 운영 회귀의 원인이었다. stalled 는 "워커가 실제로 죽었을 때만" 다시 배달하므로 둘 다 사라진다. 살아 있는 워커의 긴 세그먼트는 stall 로 판정되지 않는다.
- 부팅 복구 스캔의 "절대 시간 30분 일괄 실패" 는 2026-07-04 에 [제어된 재구동](#크래시-세그먼트는-실패-대신-제어된-재구동)으로 바뀌었고 같은 날 [운영 중 즉시 재배달](#운영-중-stalled-자동-재배달은-한-번만)(`maxStalledCount:1`)이 더해졌다. 부팅 복구 스캔은 은퇴하지 않고 함께 둔다.
- `WORKER_HEARTBEAT_TIMEOUT` 코드는 유지하되 stalled 재배달을 켜면서 뜻을 바꿨다. "30분 절대 stale" 이 아니라 "세그먼트가 stalled 재배달 시도를 모두 소진함(워커 쪽 최종 실패)" 이다. 재구동이 불가하면 `RESUME_CHECKPOINT_MISSING` 이다.

### 크래시 세그먼트는 실패 대신 제어된 재구동

결정일: 2026-07-04

크래시나 재시작으로 멈춘 `running`(입력 대기가 아닌) 세그먼트를 부팅 복구 스캔이 원자 re-claim 한 뒤 case B rehydration 으로 **재구동**하도록 바꿨다. 옛 "일괄 `failed` 표시" 를 대체한다. 사용자 결정(2026-07-03)으로 제어된 재구동을 택하고(당시 BullMQ 자동 stalled 는 끔) 에러 처리 정책 `continue` 는 미뤘다.

- **재구동인 이유**: 체크포인트 기반 재개는 "재시작 때 `running` 을 체크포인트에서 이어 간다" 고 이미 약속했는데 부팅 복구 스캔이 **일괄 실패** 처리해 약속을 어기고 있었다. 입력 대기 재개(`dispatchResumeTurn`)는 이미 모든 노드 타입으로 일반화돼 있었다. 크래시 세그먼트는 dispatch 도중의 `running` 이라 turn 핸들러가 아닌 그래프 진행으로 재구동해야 했다. `rehydrateContext` 와 `runNodeDispatchLoop` 가 노드 타입을 가리지 않아 다룰 만했다. 노드 단위 큐를 다시 들이는 것이 아니며 "한 세그먼트 = 한 프로세스" 전제는 유지한다.
- **이 결정에서 stalled 자동 재배달을 켜지 않은 이유(다음 결정으로 분리)**: `maxStalledCount>0` 자동 재배달은 **poison 이나 비멱등 세그먼트를 운영 중 사람 없이 다시 실행**시켜 크래시 시점의 통합 노드 부수효과를 자동으로 불릴 위험이 있다. 이 결정은 제어된 트리거(부팅 스캔)로 먼저 들어가 멱등 재구동 메커니즘과 경계를 검증했다.
- **세그먼트 직렬화 불변식 재검증(필수)**: 크래시 재구동은 원래 작업이 끝나지 않은 채 같은 실행에 새 세그먼트를 시작하는 재진입 경로다. 정상 경우(원래 워커가 정말 죽음)에는 `jobId=executionId` 중복 제거, `started_at` re-claim, 끝난 노드 건너뛰기로 같은 턴 이중 실행 0 이 유지된다. 남은 한계는 [남은 zombie race](#남은-zombie-race) 에 있다.
- **종결 경계(무한 재구동 방지)**: 1차 경계는 실행 시간 한도가 아니라 **트리거 자체**다. 부팅 때 한 번 도는 스캔이므로 poison 세그먼트는 부팅마다 최대 1회만 재구동된다. 빠른 반복이 아니며 배포가 버그를 고칠 수도 있다. 실행 시간 한도(`active_running_ms` 누적)는 크래시 때 시간이 덜 세어지므로 **best-effort 2차** 경계로만 작동한다. rehydration 자체가 불가하면 `RESUME_CHECKPOINT_MISSING` 으로 끝낸다.
- **예외(2026-12-26)**: 부른 쪽이 결과를 기다리던 자식 실행은 재구동하지 않고 닫는다([근거](CLE-EXEC-AWAIT.md#버려진-자식은-다시-돌리지-않는다)).
- **새 마이그레이션 없음**: re-claim 은 기존 `started_at`(부팅 복구 스캔 stale 판정과 같은 컬럼) 조건부 UPDATE 다. 끝난 노드 건너뛰기는 기존 노드 실행 행, 2차 경계는 기존 `active_running_ms`(V083)를 쓴다.
- **at-least-once 경계**: 엔진은 끝난 노드 미재실행(exactly-once)만 보장하고 크래시 시점 미완료 노드는 at-least-once 로 다시 실행한다. 통합 노드의 멱등을 노드 설정에 맡기는 기존 모델과 맞는다.
- **에러 처리 정책 `continue` 세그먼트 재개는 하지 않는다**: 이 결정 당시 안전 종료 절차의 `continue` 분기에는 장애물이 셋 있었다(에러 처리 정책 스키마 노출 선행 미충족, `continue` 가 실제 enum 에 없음, 인스턴스 사이 재개 인프라 부재). 셋 다 크래시 재구동과 관계가 없어 이 결정은 이 분기를 따로 미뤘다. 2026-11-14 결정(CLE-T-GQ7WHS)으로 그 약속 자체를 거뒀다([안전 종료와 영속 재개 큐](CLE-EXEC-RECOVERY-SHUTDOWN.md#안전-종료)).
- **기각한 대안**: (a) 새 owner·heartbeat 컬럼으로 정확히 크래시를 검출: 마이그레이션과 heartbeat 인프라 비용이 크고 BullMQ stalled 가 같은 역할을 표준으로 주므로 stalled 재배달 결정으로 흡수했다. (b) 복구 반복문에 주기 스캔 추가: 부팅 트리거로 재시작 재개는 성립하고 운영 중 크래시는 stalled 재배달이 본래 담당이라 범위 밖이다.

### 운영 중 stalled 자동 재배달은 한 번만

결정일: 2026-07-04

[제어된 재구동](#크래시-세그먼트는-실패-대신-제어된-재구동)으로 멱등 재구동 메커니즘을 검증한 뒤 운영 중 워커 크래시를 다른 워커가 바로 이어받는 **BullMQ 기본 stalled 재배달**을 켰다. 사용자 결정(2026-07-03)으로 횟수를 제한해 진행하고 세그먼트 시작 시각 영속은 마이그레이션 없이 미뤘다.

- **기본 stalled 는 같은 jobId 재처리라 seq·재발행이 필요 없다**: 처음 스케치는 크래시 재개를 `<executionId>:run:<seq>` 재발행으로 그렸다. BullMQ stalled 검출은 lock 이 만료된 **같은 작업을 그대로 다시 처리**한다(새 발행이 아니다). 그래서 `exec:run:seq` 키는 쓰지 않고 jobId=executionId 를 유지한다. `runExecutionFromQueue` 는 다시 처리하는 작업의 실행이 이미 `running` 이면 case B 재구동으로 나눈다(`pending` = 첫 실행, 종료 상태 = ack 후 버림과 함께 세 갈래).
- **`maxStalledCount=1`(피해 범위를 묶는다)**: `maxStalledCount>1` 은 poison·비멱등 세그먼트를 운영 중 사람 없이 여러 번 다시 실행해 크래시 시점 통합 노드의 중복 부수효과를 키운다. 1이면 재배달은 정확히 1회다. 소진하면 `onFailed → finalizeStalledExhausted` 가 `status='running'` 조건부로 `failed` + `WORKER_HEARTBEAT_TIMEOUT` 으로 DLQ 에 보낸다. setup 단계 throw 경로는 이미 종료 상태라 affected=0 no-op 이다. 관측은 `ExecutionRunDlqMonitorService`(재개 큐 DLQ 모니터와 같은 구조, failed ≥ 임계 경고 + cooldown)가 한다.
- **부팅 복구 스캔은 은퇴하지 않는다**: stalled 재배달은 **stall 된 작업이 있을 때만** 동작한다. 전체 재시작(재배달할 살아 있는 워커가 없음), Redis 비영속(작업 자체 소실), 작업 유실은 stall 된 작업이 없다. 그래서 부팅 때 한 번 도는 스캔을 둔다. 지식 저장소 파이프라인(`graph-extraction` stalled + `stuck-document-recovery` 부팅 스캔)도 두 메커니즘을 함께 두는 선례다.
- **DLQ 마감의 원자성(2026-08-15 원자화)**: `finalizeStalledExhausted` 는 실행 `FAILED` UPDATE 와 자식 `running` 노드 실행 cascade UPDATE **둘**을 쓴다. 둘이 각각 autocommit 이면 **일부만 커밋될 때 자식이 영원히 `running` 으로 남을** 수 있었다. 같은 두 테이블 쓰기를 하는 `cancelParkedExecution` · `markWebChatIdleTimeout` 은 이미 `dataSource.transaction` 으로 원자화돼 있었고 **이 경로만 열려 있었다.** 트랜잭션 하나로 통일했다(트랜잭션 안에서 두 UPDATE, 커밋 뒤 발행).
- **`updateExecutionStatus` else 분기 원자화(2026-08-30)는 위 DLQ 건과 목적이 다르다**: DLQ 마감 원자화는 두 테이블의 부분 커밋을 막는다. else 분기 원자화는 결과 확인 코드의 throw 가 자기 UPDATE 를 되돌리게 한다. 결정은 [실행 상태 머신과 대기·재개](CLE-EXEC-STATE.md) Rationale 의 "짝 없는 직접 마감도 트랜잭션 안에서 한다" 에 있다.
- **at-least-once 경계는 제어된 재구동 모델을 이어받는다**: 이 결정은 완료 노드 exactly-once · 미완료 노드 at-least-once 경계를 바꾸지 않는다.
- **시작 시각 영속을 미뤄 시간 과소 계산은 남는다**: 세그먼트 시작 시각 영속(`active_running_ms` 정밀 flush)은 마이그레이션이 필요해 이 결정 범위에서 뺐다. [안전 종료와 영속 재개 큐](CLE-EXEC-RECOVERY-SHUTDOWN.md#rationale) 의 시간 과소 계산 항목 참조.
- **남은 zombie race**: [본문](#남은-zombie-race) 밖에 좁은 race 가 하나 더 있다. `finalizeStalledExhausted` 가 발동하는 순간 부팅 복구 스캔이 같은 stale `running` 을 re-claim 해 재구동 중이면 조건부 UPDATE(`WHERE status='running'`)가 정상 재구동을 `WORKER_HEARTBEAT_TIMEOUT` 으로 잘못 마감할 수 있다. "작업 stalled 소진" 과 "부팅 스캔" 이 겹치는 아주 좁은 창에 한정되며 시작할 때 읽은 끝난 노드만 보존된다. 노드마다 DB 를 다시 확인하지 않으므로 세그먼트가 겹치면 끝난 노드도 다시 돌 수 있다. 완전한 차단은 세그먼트 시작 시각·owner 토큰 영속(미룸)에 달려 있다.

### 작업을 잃은 대기 중 실행은 부팅 스캔이 취소한다

결정일: 2026-07-04

동시 실행 제한에 걸려 지연 재발행된 작업은 jobId 없는 자동 id 다. Redis 비영속이나 eviction 으로 **사라지면 다시 가져갈 작업이 없어** 그 `pending` 행이 영원히 남는다. 큐 대기 한도는 소비자가 작업을 가져갈 때만 검사하므로 이런 실행은 검사를 받지 못한다. 이 틈을 부팅 복구 스캔(`recoverOrphanPendingExecutions`)으로 막는다.

- **같은 함수와 트리거를 다시 쓴다(별도 스캐너·주기 tick 없음)**: 부팅 복구 스캔(`onApplicationBootstrap` 1회 + 전역 lock)에 `pending` 스캔을 더한다. "heartbeat 대신 stalled 로 일원화, 새 주기 스캐너는 두지 않는다" 원칙을 유지한다. 별도 lock·env·마이그레이션이 없다.
  - **원칙의 범위는 작업이 있는 엔진 복구에 한정된다**: "새 주기 스캐너를 두지 않는다" 는 BullMQ 작업이 있는 `running`/`pending` 의 엔진 복구에 대한 원칙이다(stalled 재배달이 본래 담당이라 주기 스캔이 필요 없다). 입력 대기 park 의 클라이언트 이탈 회수(웹채팅 위젯 토큰 영구 만료, EIA-RL-07)는 이 원칙과 **관계없다.** park 는 정의상 작업이 없어 엔진 복구 대상이 아니다. 그 회수는 EIA 계층의 토큰 수명 반복 sweep(EIA-RL-06 의 짝, `execution_token` 만료 기반)이 맡는다. 원칙의 예외가 아니라 원칙이 다루지 않는 다른 층·다른 신호의 작업이다.
- **`pending` 은 취소, `running` 은 재구동(상태마다 다름)**: `running` stale 은 부분 완료 노드라는 **진행 흔적**이 있어 case B 로 손실 없이 재구동한다. `pending` 은 첫 세그먼트도 시작하지 않아 재구동할 흔적이 없고 큐 대기 한도를 **이미 넘었다.** 그래서 큐 대기 한도의 `cancelled`(`EXECUTION_QUEUE_WAIT_TIMEOUT`)를 그대로 적용한다. 소비자가 가져갔을 때의 결과(재발행 → 재검사 → 취소)와 같으므로 바로 취소하는 편이 단순하고 안전하다. 오래된 실행을 `running` 으로 되살리지 않는다.
- **멱등하고 race 에 안전하다**: 대상은 `queued_at < now − EXECUTION_QUEUE_WAIT_TIMEOUT_MS` 인 `pending` 이다. [기다리는 자식 실행](CLE-EXEC-AWAIT.md)은 뺀다. 회수는 기존 `markQueueWaitTimeout` 을 다시 쓴다. 동시에 소비자가 들이거나 취소해도 affected=0 no-op 으로 끝난다.
- **한도 안쪽의 작업 없는 실행**: 아직 한도 전인 실행은 다음 부팅 스캔에서 회수한다. 운영 중 필요할 때 도는 복구 트리거는 stalled 재배달 관측성과 함께 따로 검토한다.

### 재개 턴 중 크래시한 멀티턴 AI 노드는 그 턴을 다시 돌린다

결정일: 2026-11-19

**문제**: case B 는 끝나지 않은 노드를 새 행으로 처음부터 다시 실행한다. 멀티턴 AI 노드가 재개 턴의 LLM 호출 중 크래시하면 새 행은 turnCount 0 에서 첫 메시지를 기다리며 park 한다. 처리 중이던 사용자 메시지는 답을 받지 못하고 사라지고 LLM 에 넘기는 messages 는 system 하나뿐이다. 실행의 `conversation_thread` 는 rehydrate 로 되살아나 화면에는 이전 턴이 보이는데 LLM 은 그 대화를 모른다(NERV Task `CLE-T-4196DR` e2e 실측).

**결정(사람 결정, NERV Task `CLE-T-K9RZQV`)**: 옛 행에 남은 재개 스냅샷과 `_resumeCheckpoint` 로 새 행의 `_resumeState` 를 만들고 처리 중이던 입력으로 그 턴을 다시 돌린다. 마지막 턴 재시도와 같은 재구성기(`buildRetryReentryState`)를 쓴다. 스냅샷이 없거나 손상됐을 때, 대상 행을 하나로 고를 수 없을 때, 재생 중 또 크래시해 새 행에 스냅샷이 없을 때는 지금 동작(처음부터)으로 돌아간다.

- **처음부터 다시 시작하고 `conversation_thread` 로 LLM 문맥만 되살리는 안 기각**: 사용자가 같은 메시지를 다시 보내야 하고 핸들러 런타임 상태(`pendingFormToolCall`, 정보 추출기의 `partialResult` 등)는 여전히 사라진다.
- **지금 동작을 유지하는 안 기각**: 화면의 대화와 LLM 문맥이 어긋난 채 남는다.
- **체크포인트 결손을 case A 처럼 `RESUME_INCOMPATIBLE_STATE` 로 끝내는 안 기각**: case A 는 도착한 사용자 입력을 처리할 수 없어 대화를 끝내고 새로 시작하라고 안내한다. case B 는 서버 시작 때 사용자 입력 없이 도는 재구동이고, 노드를 처음부터 다시 실행하는 기존 동작이 이미 안전한 기본값이다. 노드 하나의 상태가 없다고 실행 전체를 취소할 이유가 없다.
- **대가**: 그 턴의 LLM 호출과 도구 실행이 한 번 더 일어날 수 있다. 크래시 시점 미완료 노드의 at-least-once 원칙([멱등성 계약](CLE-EXEC-RECOVERY-REHYDRATE.md#멱등성-계약)) 안이다. 완료 노드 비재실행과 재개 스냅샷 저장 순서는 바꾸지 않는다.

## 구현 위치

- `codebase/backend/src/modules/execution-engine/recovery/stuck-execution-recovery.service.ts` (`StuckExecutionRecoveryService` — 부팅 복구 스캔 `recoverStuckExecutions` 와 단계 `recoverOrphanPendingExecutions`)
- `codebase/backend/src/modules/execution-engine/queues/execution-run.processor.ts` (stalled 재배달 설정과 소진 처리)
