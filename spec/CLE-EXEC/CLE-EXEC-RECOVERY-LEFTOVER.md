---
id: "CLE-EXEC-RECOVERY-LEFTOVER"
title: "장애 복구와 안전 종료 — 끝난 실행에 남은 상태 정리"
type: "design"
version: 3
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC-RECOVERY"
ancestors: ["CLE-VISION", "CLE-EXEC", "CLE-EXEC-RECOVERY"]
area: "CLE-EXEC"
content_hash: "994b9ba354979ce0ffa1c46fb6db896b24b0561f263ac449b698502ca01ec4fe"
read_as: "approved_fallback"
task: "CLE-T-ZD6VKJ"
source_paths: []
mirror_sha256: "c5131e3fceb2ee05529a585b672a04a0a210eaa4558fed497e499ff5e86efae0"
etag: "sha256-b1e5edef37414c3d2415b9762766e0e334b335379335c32b16529f52dabb57ae"
---
## 개요

이 문서는 [장애 복구와 안전 종료](CLE-EXEC-RECOVERY.md) 의 하위 문서로, 실행이 끝난 뒤에도 남은 상태를 부팅 복구 스캔이 정리하는 두 단계를 정한다. (d) 는 노드 실행 행을 닫고 (e) 는 멈춘 재시도 턴의 실행을 닫는다. 스캔을 언제 돌리고 어떤 lock 을 잡는지는 [크래시 재구동과 부팅 복구 스캔](CLE-EXEC-RECOVERY-REDRIVE.md#부팅-복구-스캔) 이 정한다.

두 단계는 실행을 다시 돌리지 않는다. 이미 끝난 것으로 표시된 실행의 기록만 맞춘다.

## 종결된 실행 아래 남은 노드 실행 행

2026-11-12 에 구현됐다. 스캔의 (d) 단계(`closeOrphanRunningNodeExecutions`)는 실행이 이미 끝났는데 노드 실행 행만 `running` 으로 남은 경우를 닫는다. case B 의 옛 행 마감(`failOrphanRunningNodeExecutions`)은 실행이 `running` 일 때만 돌아서 이 행에 닿지 않는다([멱등성 계약](CLE-EXEC-RECOVERY-REHYDRATE.md#멱등성-계약)).

- **대상**: 부모 실행이 종결 상태(`completed` · `failed` · `cancelled`)이고 노드 실행 행이 `running` 인 행이다. 그 행의 `started_at` 이 `STUCK_RECOVERY_STALE_MS`(30분)보다 오래돼야 한다.
- **제외**: 부모 체인에 Background 노드(타입 `background`) 행이 있는 행은 닫지 않는다. 부모 체인은 `parent_node_execution_id` 를 위로 따라가고 깊이 한도는 64 다. 한도 안에서 최상위 행(부모가 없는 행)에 닿지 못한 행도 닫지 않는다. 그런 행은 Background 조상이 없다고 확인할 수 없다. Background 본문은 부모 실행이 끝난 뒤에도 같은 executionId 로 돈다. `maxDurationMs` 가 0 이면 시간 한도도 없다. 그래서 본문 안 컨테이너 행이 30분 넘게 살아 있을 수 있다. 크래시로 남은 본문 행은 [본문 작업이 다시 배달될 때](CLE-EXEC-RECOVERY-RESTORE.md#background-본문의-행) 닫힌다.
- **건드리지 않는 행**:
  - `started_at` 이 30분 안쪽인 행. 마지막 턴 재시도 재진입 턴의 살아 있는 새 행이 여기 든다. 그 턴 동안 실행은 `failed` 이고 새 행은 `running` 이다. 취소 커밋 뒤 노드 마감 전의 짧은 창에 있는 행도 여기 든다.
  - `waiting_for_input` 노드 실행 행.
  - 비종결 실행(`running` · `pending` · `waiting_for_input`) 아래의 행.
- **처리**: 조건부 UPDATE(`status='running'` 인 행만)로 행을 `failed` 로 바꾼다. `finished_at` 은 지금 시각이고 `error.message` 는 `Node run left running under a finished execution; closed by boot recovery scan` 이다. 고른 뒤 그 사이 닫힌 행은 조건에 걸리지 않아 덮지 않는다. 실행 상태는 바꾸지 않는다. 실행이 이미 끝났으므로 이벤트를 내지 않는다. 닫은 건수는 warn 로그로 남긴다.
- **best-effort**: 이 단계가 실패해도 부팅을 막지 않는다. 예외는 error 로그로만 남기고 다음 부팅 스캔이 같은 행을 다시 본다. lock 을 잡지 못한 인스턴스는 이 단계도 건너뛴다.
- **덮는 출처**: 아래 세 경우는 모두 「부모 실행 종결 + 노드 실행 행 `running`」 이라 한 조건으로 닫힌다.
  1. 마지막 턴 재시도(`retry_last_turn`)의 2차 claim(`claimSpawnedRetryRow`)이 재배달을 버려서 남은 `running` 새 행. 실행은 `failed` 다.
  2. 2차 claim 이 성공한 뒤 난 크래시로 남은 새 행. 서브 워크플로우 호출 노드의 새 행도 같다. 그 뒤의 재배달은 claim 에 실패해 1 과 같이 끝난다.
  3. 취소의 짝 전이가 실행을 `cancelled` 로 커밋한 뒤 `markNodeCancelled` 가 끝나기 전에 크래시해 남은 행.
  - `retryLastTurn` 이 새 행을 만든 뒤 재진입 작업을 잃은 경우도 모양이 같아 함께 닫힌다.
- **대가**: 이 단계는 부팅 때만 돈다. 그래서 다음 부팅 스캔 전까지 그 행은 타임라인과 진행률 집계에 `running` 으로 보인다. 재부팅이 없으면 계속 남는다. 마지막 턴 재시도가 claim 에 실패한 배달을 버리는 결정은 그대로다. 결정 근거는 [Rationale](#종결된-실행-아래-남은-running-노드-행은-부팅-스캔이-닫는다) 에 있다.

## 멈춘 재시도 턴의 실행

스캔의 (e) 단계(`closeInterruptedRetryExecutions`)는 [마지막 턴 재시도](CLE-EXEC-STATE-RETRY.md#마지막-턴-재시도-재진입)가 도는 중에 서버가 멈춘 실행을 닫는다. 재시도 턴은 실행을 `failed` 로 둔 채 `finished_at` · `error` · `duration_ms` 를 비우고 시작한다. 턴이 끝나지 못하면 이 모양이 그대로 남아 같은 실행의 재시도가 모두 거절되고 실행 상세에는 에러가 보이지 않는다.

- **대상**: `status='failed' AND finished_at IS NULL` 인 실행이다. `failed` 로 끝나는 전이는 늘 `finished_at` 을 함께 쓰므로 이 모양은 재시도 턴에서만 생긴다.
- **건드리지 않는 실행**: 그 실행에 `started_at` 이 30분(`STUCK_RECOVERY_STALE_MS`) 안쪽인 노드 실행 행이 하나라도 있으면 다른 인스턴스에서 턴이 돌고 있을 수 있다. 다음 부팅 스캔이 다시 본다. 재시도는 턴을 시작하기 전에 새 행을 만들므로 새 행의 시작 시각이 턴의 나이다.
- **처리**: 조건부 UPDATE(대상 조건을 그대로 다시 확인한다)로 `finished_at` 에 지금 시각을, `error` 에 `code='SERVER_INTERRUPTED'` 와 메시지 `Server stopped while the last turn was being retried` 를 쓴다. `duration_ms` 는 다른 종결과 같은 식으로 계산한다. 상태는 `failed` 그대로다.
- **이벤트를 내지 않는다**: 실행이 처음 실패할 때 `execution.failed` 와 알림이 이미 나갔다. 닫은 건수는 warn 로그로 남긴다.
- **그 뒤**: `finished_at` 이 채워졌으므로 `_retryState` 가 남은 다른 노드는 TTL 안에서 다시 재시도할 수 있다. 멈춘 턴의 `_retryState` 는 이미 소비돼 그 턴은 다시 재시도할 수 없다.
- **best-effort**: 실패해도 부팅을 막지 않는다. 예외는 error 로그로만 남기고 다음 부팅 스캔이 다시 본다.
- **순서**: (d) 다음에 돈다. (d) 가 먼저 닫아야 실행이 닫힌 뒤에 `running` 행이 남지 않는다. (d) 가 빼는 행(Background 본문 행)은 남을 수 있다.
- **대가**: 부팅 때만 돈다. 그 전에는 중지 API 로 닫을 수 있다([재시도 턴 중 취소](CLE-EXEC-STATE-RETRY.md#재시도-턴-중-취소)). 중지 버튼은 재시도를 보낸 편집기에만 보인다([실행 중지](CLE-EXEC-RUN-START.md#실행-중지)). 턴을 돌리던 서버가 없으므로 이때는 `execution.cancelled` 이벤트가 나가지 않는다.

## Rationale

### 종결된 실행 아래 남은 running 노드 행은 부팅 스캔이 닫는다

결정일: 2026-11-12

실행이 이미 끝났는데 노드 실행 행만 `running` 으로 남는 경로가 셋 있었다(본문 「덮는 출처」). case B 의 옛 행 마감은 실행이 `running` 일 때만 돌아서 이 셋에 닿지 않았고 이 행들은 타임라인과 진행률 집계에 계속 `running` 으로 보였다. 사람 결정(2026-11-12, 질문 `01a1d022-3e40-73d0-8e98-624fd8f2033e`)으로 부팅 복구 스캔에 (d) 단계를 더했다.

- **한 조건으로 닫는다**: 세 경로는 모두 「부모 실행 종결 + 노드 실행 행 `running`」 이다. 경로마다 정리 코드를 두지 않고 이 조건 하나로 닫는다.
- **임계는 30분이다**: 실행 단위 stale 판정의 `STUCK_RECOVERY_STALE_MS` 를 다시 쓴다. 새 설정 값은 두지 않는다. (d) 에서 이 임계는 실행이 이미 종결된 노드 실행 행에만 적용한다. 그래서 [2026-06-04 결정](CLE-EXEC-RECOVERY-REDRIVE.md#워커-크래시-복구를-stalled-재배달로-일원화) 이 지적한 오탐(정상적으로 오래 도는 실행, 입력 대기 실행)과 대상이 겹치지 않는다.
- **Background 본문 행은 뺀다**: Background 본문은 부모 실행이 끝난 뒤에도 돌고 `maxDurationMs` 가 0 이면 끝나는 시각도 없어 30분 임계로는 살아 있는 본문 행을 가를 수 없다. 대가로 크래시로 남은 본문 행은 이 단계가 닫지 못한다.
- **상태는 `failed` 다**: 사용자가 취소한 것이 아니고 서버 쪽 비정상 종료다. case B 의 옛 행 마감도 `failed` 로 닫으므로 그와 맞췄다.
- **마지막 턴 재시도의 버림 결정은 그대로 둔다**: claim 에 실패한 배달은 계속 버린다. 이전 방식은 claim 앞에서 `_retryState` 가 없으면 손상으로 보고 행을 `failed` 로 표시했다. 그 방식은 다른 배달이 처리 중인 살아 있는 행까지 `failed` 로 만들었다. 남은 행은 버림을 되돌리지 않고 이 단계가 나중에 닫는다.
- **기각: 주기 스윕**: 재부팅 없이도 행이 닫힌다는 이점이 있다. 대신 새 BullMQ 반복 작업과 Redis 키 등재가 필요해 [비동기 큐와 Redis 키 목록](../CLE-PLAT/CLE-PLAT-QUEUE.md) 까지 바뀐다. 이점에 비해 바뀌는 표면이 커서 택하지 않았다.
- **기각: 30분보다 짧은 임계**: 마지막 턴 재시도의 재진입 턴은 실행이 `failed` 인 채 새 행이 `running` 으로 돈다. 남은 행과 모양이 같다. 임계를 줄이면 살아 있는 재진입 턴의 행을 닫을 위험이 커진다.
- **대가**: 부팅 때만 돌므로 그 전까지 행이 `running` 으로 보인다. 2차 claim 뒤의 예외는 `closeRowIfRunning` 이 바로 닫는다(턴 진입 전 예외는 2026-12-26 부터, NERV Task `CLE-T-AMTCYH`). 그래서 이 대가는 크래시에만 남는다.

### 최상위 행에 닿은 체인의 행만 닫는다

결정일: 2026-11-14

(d) 단계는 Background 조상이 있는 행을 빼려고 부모 체인을 깊이 64까지 따라간다. 처음 구현은 한도 안에서 Background 행을 찾지 못하면 그 행을 닫았다. 그래서 Background 행이 65번째 이후 조상이면 살아 있는 본문 행도 닫힐 수 있었다.

- **최상위 도달을 확인한 행만 닫는다**: 부모가 없는 행, 또는 한도 안의 조상 가운데 부모가 없는 행이 있는 행만 닫는다. 한도를 넘는 체인, 순환하는 체인, 없는 행을 가리키는 부모 포인터는 모두 닫지 않는다. 체인이 한도 안에 드는 행은 결과가 바뀌지 않는다.
- **대가**: 체인은 서브 워크플로우 호출(재귀 한도 10)과 컨테이너 · Background 중첩으로 길어진다. 컨테이너 중첩에는 한도가 없어 64 를 넘는 체인도 만들 수는 있다. 그런 체인 끝에 크래시로 남은 행은 이 단계가 닫지 못하고 다음 부팅에도 `running` 으로 남는다. 살아 있는 본문 행을 닫는 쪽보다 남기는 쪽을 골랐다.
- **부모 행이 지워진 체인은 가르지 못한다**: `parent_node_execution_id` 는 `ON DELETE SET NULL` 이다(V012). 실행 중에 워크플로우 저장이나 노드 삭제로 서브 워크플로우 · 컨테이너 · Background 노드가 지워지면 `node_execution.node_id` 의 `ON DELETE CASCADE` 로 그 노드의 실행 행도 지워지고 자식 행의 부모 포인터는 NULL 이 된다. 이 행은 DB 에서 진짜 최상위 행과 구별되지 않는다. 노드의 `container_id` 도 `ON DELETE SET NULL` 이라 노드 그래프로도 원래 부모를 찾을 수 없다. 그래서 이런 행이 30분 넘게 `running` 이면 이 단계가 닫는다. 닫히는 것은 실행 내역의 행 표시뿐이고 돌고 있는 본문은 멈추지 않는다. 노드가 끝나면 엔진이 그 행을 다시 저장해 표시가 돌아온다. 인스턴스가 하나면 부팅 전에 본문도 이미 멈췄다.
- **기각: FK 를 RESTRICT 나 CASCADE 로 바꾸기**: RESTRICT 는 실행 이력이 있는 노드를 지우지 못하게 해 워크플로우 편집이 막힌다. CASCADE 는 실행 이력의 자식 행까지 지운다. V012 가 SET NULL 을 고른 이유(부모 행이 지워져도 자식 기록을 남긴다)와도 어긋난다.
- **기각: 노드 그래프 대조**: 지워진 노드는 그래프에 남지 않고 `container_id` 도 NULL 이 돼 원래 부모를 되찾을 수 없다.
- **기각: 실행 중 노드 삭제 막기**: 워크플로우 편집 규칙을 바꾸는 큰 변경이고 얻는 것은 표시 한 줄이다.

### 멈춘 재시도 턴의 실행도 부팅 스캔이 닫는다

결정일: 2026-12-27

재시도 턴이 멈춘 실행은 `failed` 인데 종료 시각과 에러가 없었다. 처음에는 `_retryState` 의 TTL(기본 60분)이 재시도 상한이라 이 상태를 받아들였다. TTL 이 지나면 어차피 재시도할 수 없다는 근거였다. 그러나 TTL 이 지난 뒤에도 실행 기록에는 실패 이유와 걸린 시간이 영영 비어 있고, TTL 안에서도 멀쩡한 다른 노드의 재시도까지 거절됐다.

- **판정은 최근 30분 안에 시작한 노드가 있는지로 한다**: 턴이 살아 있는지 DB 에는 표시가 없다. (d) 와 같은 `STUCK_RECOVERY_STALE_MS` 를 쓰면 (d) 가 남긴 `running` 행이 있는 실행을 (e) 가 먼저 닫는 일이 없다. 2026-07-04 에 폐기한 실행 단위 30분 일괄 실패와는 대상이 다르다. 그 방식은 도는 `running` 실행을 실패로 바꿨다. 이 단계는 이미 `failed` 인 실행의 빈 필드만 채운다.
- **대가**: 노드 하나가 30분 넘게 도는 재시도 턴이 다른 인스턴스에 살아 있으면 그 실행도 닫힌다. 그 뒤 같은 실행의 다른 노드를 재시도하면 두 턴이 함께 돌 수 있다. 부팅이 겹치고 한 노드가 30분을 넘겨야 생기는 일이라 받아들인다. 살아 있던 턴이 끝나면 그 결과가 `finished_at` 과 `error` 를 다시 쓴다.
- **중지가 이벤트를 내지 않는 것은 받아들인다**: 실행을 중지하는 요청은 재시도 턴이 아직 도는지 알 수 없다. 여기서 `execution.cancelled` 를 내면 살아 있는 턴이 취소를 알아채고 마감할 때 같은 이벤트가 한 번 더 나간다. 실행 상태는 DB 에 바로 `cancelled` 로 남는다. 중지를 누른 편집기는 중지 응답이나 이어지는 폴링 응답으로 실행을 끝난 상태로 바꾼다([화면 반영](CLE-EXEC-RUN-START.md#실행-중지)). 같은 실행을 열어 둔 다른 화면은 새로고침하거나 [REST 폴링 대체 경로](CLE-EXEC-RUN-SYNC.md#노드-결과-수집) 로 응답을 받아야 취소를 안다.
- **재구동하지 않는다**: 재시도 턴은 사용자가 고른 행동이고 배달 claim 이 이미 `_retryState` 를 지웠다. 다시 돌리면 도구 호출이 사용자 모르게 되풀이될 수 있다.
- **에러 코드는 새로 만들지 않는다**: 서버가 멈춰 끝난 실행을 뜻하는 `SERVER_INTERRUPTED` 가 이미 있다. 노드 경계 확인도 이 코드를 읽어 dispatch 를 멈춘다([노드 취소 규칙 10](CLE-EXEC-CANCEL-DBGUARD.md#db-관측-취소-가드)). 그래서 같은 실행의 Background 본문이 다른 인스턴스에서 30분 넘는 노드를 돌리고 있었으면 그 노드가 끝난 뒤 본문도 멈춘다. 안전 종료가 실행을 닫을 때와 같은 결과라 따로 가르지 않는다. 처음 실패한 이유는 claim 이 비워 되살릴 수 없다. 그 이유는 실패한 노드 실행 행의 `error` 에 남아 있다.
- **기각: 옛 에러를 따로 보관하기**: 새 컬럼이나 `_retryState` 확장이 필요하다. 노드 실행 행에 같은 내용이 있어 얻는 것이 적다.
- **기각: 재시도 명령이 오면 그 자리에서 되찾기**: 명령을 받은 서버는 턴이 다른 인스턴스에서 도는지 알 수 없다. 살아 있는 턴의 표지를 풀면 두 턴이 함께 돈다.

## 구현 위치

- `codebase/backend/src/modules/execution-engine/recovery/stuck-execution-recovery.service.ts` (`closeOrphanRunningNodeExecutions` · `closeInterruptedRetryExecutions`)
- `codebase/backend/src/modules/execution-engine/recovery/orphan-running-node-executions.sql.ts` (종결된 실행 아래 남은 노드 실행 행을 고르는 SQL)
- `codebase/backend/src/modules/executions/utils/last-turn-retry.ts` (마지막 턴을 재시도하는 실행인지 가리는 조건)
