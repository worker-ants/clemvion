---
id: "CLE-EXEC-STATE-RETRY"
title: "실행 상태 머신과 대기·재개 — 마지막 턴 재시도"
type: "design"
version: 19
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC-STATE"
ancestors: ["CLE-VISION", "CLE-EXEC", "CLE-EXEC-STATE"]
area: "CLE-EXEC"
content_hash: "81b3ef3c45c65c05b2f7802c6fed21c1cfa35ead7e58212b6e17b31fdb37ca6b"
read_as: "approved_fallback"
task: "CLE-T-BHBXYK"
source_paths: []
mirror_sha256: "20981aa7aae5b8a7c4c6e3d15dfdf4881812cfbad59e8dc4b572618e47c80475"
etag: "sha256-d316cb19052f8ee34ba74bb1cf754f146c6b5069ffe0c576aca12ea6ba96c6b0"
---
## 개요

이 문서는 [실행 상태 머신과 대기·재개](CLE-EXEC-STATE.md) 의 하위 문서로 AI 에이전트(멀티턴)·SOP 에이전트 노드의 마지막 턴 재시도(`retry_last_turn`)를 정한다. 재시도용 보존 예외 `_retryState`, 재진입 흐름, 작업 배달 claim, 재시도 전제, 재시도 턴 중 취소를 다룬다. 실행 상태의 `failed → running` · `failed → waiting_for_input` 전이와 `allowRetryReentry` opt-in 의 DB 가드 규칙은 부모 문서의 [허용 전이](CLE-EXEC-STATE.md#허용-전이) 와 [원자성 보장](CLE-EXEC-STATE.md#원자성-보장) 에 있다. 재구성에 쓰는 `buildRetryReentryState` 와 식별 필드 불변식은 [입력 대기와 재개 상태](CLE-EXEC-STATE-RESUME.md#보존-예외-_resumecheckpoint) 에 있다.

## 보존 예외 `_retryState`

노드가 재시도 가능한 에러(`output.error.details.retryable === true`)로 끝나면 실패한 턴을 다시 돌릴 상태를 `_retryState` 로 남긴다. 최상위 필드이며 노드 출력 다섯 필드의 예외다. 재시도를 받는 노드는 AI 에이전트(멀티턴)와 SOP 에이전트다. 만드는 쪽과 담는 값은 노드마다 다르다.

| 노드 | 만드는 쪽 | 재시도 가능한 에러 | 담는 턴 전 상태 | 다시 도는 범위 |
| --- | --- | --- | --- | --- |
| AI 에이전트(멀티턴) | `buildMultiTurnFinalOutput` | HTTP 429·5xx·네트워크 타임아웃 | `_resumeState` 의 부분집합 | 마지막 사용자 메시지부터 LLM 을 다시 부른다 |
| SOP 에이전트 | `buildSopRetryState` | LLM 에러 분류 `rate_limit`·`unavailable`·`timeout`([에러 코드](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#에러-코드)) | [재개 체크포인트](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#재개-체크포인트) 필드와 `messages`·`turnCount` | 턴 전 runner 상태와 그 턴의 입력으로 턴 전체를 다시 돌린다 |
| 정보 추출기 | 없음 | 해당 없음 | 해당 없음 | 재시도를 받지 않는다. `retryable` 이 true 인 에러로 끝나도 `_retryState` 를 만들지 않는다 |

- 재시도 대상인지는 명령 처리와 재시도 턴 시작(`RetryTurnService`) 모두 노드 종류를 가리지 않고 `_retryState` 가 있는지만 보고 판단한다. 그래서 대상 노드는 이 필드를 만드는 쪽이 정한다.
- 최종 출력을 저장할 때 AI 턴 처리(`AiTurnOrchestratorService`)는 `_resumeState` 만 지우고 `_retryState` 를 남긴다. 그래서 `NodeExecution.outputData._retryState` 로 DB 에 저장된다. 다음 노드에는 구조화 출력의 `output` 만 넘어가므로 이 필드는 다음 노드 입력에 들어가지 않는다.
- 모양은 위 표의 턴 전 상태에 실패한 사용자 메시지(`lastUserMessage`·`lastUserMessageSource`)와 `expiresAt: ISO 8601` 을 더한 것이다. SOP 에이전트의 결정 턴이 실패했으면 사용자 메시지 대신 `approval: { approvalRequestId }` 를 싣고 재시도는 결정 턴을 다시 돈다([SOP 승인 요청 「LLM 에러」](../CLE-SOP/CLE-SOP-APPROVAL.md#llm-에러)). AI 에이전트는 메모리 전략이 `persistent` 이면 메모리 범위 키(`memoryScopeKey`)도 싣고 추출 기준점(`memoryState`)과 대화 맥락 주입 기록(`contextInjection`)은 값이 있을 때 싣는다([멀티턴 대화의 메모리 설정](../CLE-AI/CLE-AI-MEMORY.md#멀티턴-대화의-메모리-설정)). TTL 기본값은 60분이고 환경 변수 `AI_RETRY_STATE_TTL_MINUTES` 로 바꾼다. 자격 증명 제외 방식은 `_resumeState` 와 같다(허용 목록). 표현식 resolver 와 자동완성에 노출하지 않는다. 필드 목록은 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT-FLOW.md#421-보존-예외--_resumecheckpoint--_retrystate) 의 보존 예외 절에 있다.
- 턴 전 상태에는 실패한 턴의 토큰 · 메시지 · LLM 호출 기록을 넣지 않는다. 그래서 재시도해도 두 번 세지 않는다([실패한 턴의 기록](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#실패한-턴의-기록)). AI 에이전트의 폼 제출 턴이 실패했으면 기다리던 폼 정보(`pendingFormToolCall`)도 담아 재시도한 제출을 폼 답으로 처리한다.
- **소비(원자적)**: WebSocket 명령 `execution.retry_last_turn` 이 `nodeExecutionId` 로 `_retryState` 를 찾는다. `expiresAt` 을 확인한 뒤 **같은 트랜잭션에서 `_retryState` 키를 지우고(소비) 새 노드 실행 행을 만든다**. 이어 재개 큐(`execution-continuation`)에 `retry_last_turn` 작업을 발행하고 워커가 새 행을 `_retryState` 로 채워 멀티턴 루프에 다시 들어간다. 키 삭제가 affected=1 인 쪽만 진행하므로 동시에 온 재시도가 행을 두 번 만들지 않는다. TTL 이 지났거나 이미 소비된 `_retryState` 는 `RETRY_STATE_NOT_FOUND` 다. 재시도 턴을 돌리려면 워커 컨텍스트가 필요해 WebSocket gateway 가 동기로 처리할 수 없으므로 재개 큐로 넘긴다.
- 사용자 쪽 흐름은 AI 에이전트는 [AI 에이전트 노드 출력과 디버그](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT.md) 의 멀티턴 에러 포트 절, SOP 에이전트는 [SOP 에이전트 노드 — 실행 「재시도」](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#재시도) 에 있다.

## 마지막 턴 재시도 재진입

마지막 턴 재시도(`retry_last_turn`)는 재시도 가능한 에러로 끝난 AI 에이전트(멀티턴)·SOP 에이전트 노드의 마지막 턴을 같은 실행 안에서 다시 돌린다. 턴 안에서 다시 도는 범위는 [위 표](#보존-예외-_retrystate)처럼 노드마다 다르다. [재실행](CLE-EXEC-RERUN.md) 과 다르다.

```mermaid
sequenceDiagram
  participant C as 클라이언트
  participant G as WebSocket gateway
  participant R as RetryTurnService
  participant Q as 재개 큐 워커
  C->>G: execution.retry_last_turn(nodeExecutionId)
  G->>R: retryLastTurn
  R->>R: 실행 failed 확인, _retryState 소비, 새 노드 실행 행 생성
  R->>Q: retry_last_turn 작업 발행
  Q->>R: applyRetryLastTurn
  R->>R: 새 행의 inputData._retryState 원자 소비(claim)
  R->>R: 실행 failed 재확인
  R->>R: SOP 에이전트 노드면 그래프 읽기, 호출 경로 확인
  R->>R: 실행 단위 claim(finished_at 등 옛 실패 필드 비움)
  R->>R: 서브 워크플로우 안의 노드면 호출 노드마다 새 행 생성
  R->>R: 마지막 턴 다시 실행(실행은 failed 그대로)
  alt 대화 종료·성공
    R->>R: 실행 failed → running → completed
  else 다음 입력 대기
    R->>R: 실행 failed → waiting_for_input (park)
  else 다시 실패
    R->>R: 실행 failed (재시도 가능이면 새 _retryState)
  end
```

1. 재시도는 **새 노드 실행 행을 만들어** 마지막 턴을 다시 돌린다. 기존 `failed` 행은 그대로 둔다. 턴이 도는 동안 실행은 `failed` 이고 턴이 끝나 다음 노드로 갈 때 `failed → running` 으로 바뀐다. 서브 워크플로우 안의 노드면 바깥 호출 노드의 새 행도 만든다([서브 워크플로우 안의 노드](#서브-워크플로우-안의-노드)).
2. 재시도 턴이 대화를 끝내지 않으면 `reparkAiResumeTurn` 이 실행을 `waiting_for_input` 으로 park 하고 세그먼트를 끝낸다. 멀티턴 노드의 마지막 턴 재시도에서 가장 흔한 경로다. 이후 재개는 일반 `waiting_for_input → running` 경로(원자 claim)로 합류하므로 opt-in 은 이 한 번의 park 에만 필요하다.
3. 재시도 턴이 성공하면 실행은 `completed` 로, 다시 실패하면 `failed` 로 마감한다. 재시도 가능한 에러로 다시 실패하면 새 `_retryState` 를 남겨 다시 재시도할 수 있다. 서브 워크플로우 안의 노드는 다시 실패해도 호출 노드의 에러 포트로 이어질 수 있다([서브 워크플로우 안의 노드](#서브-워크플로우-안의-노드)).
4. **작업 배달 claim**: `applyRetryLastTurn` 은 새 행의 `inputData._retryState` 키를 조건부 UPDATE 로 원자 소비한다. affected=1 인 배달만 진행한다.

   ```sql
   UPDATE node_execution SET input_data = input_data - '_retryState'
    WHERE id = :id AND status = 'running' AND jsonb_exists(input_data, '_retryState')
   ```

   두 조건이 모두 필요하다. `jsonb_exists` 가 경쟁을 가른다. `status = 'running'` 이 없으면 이미 끝난 턴을 다시 돌린다. `inputData` 에 쓰는 지점은 행을 만들 때뿐이라 턴이 `completed` 로 끝나도 키가 남기 때문이다.
5. claim 은 크래시로 중단된 턴의 BullMQ 재배달도 막는다. 이 claim 에서 버려진 새 행은 `running` 으로 남을 수 있다. 버려지는 시점의 실행은 이미 `failed` 라 부팅 복구 스캔의 재구동 대상(오래 멈춘 `running` 실행)이 아니기 때문이다. 워커 진입 때 실행 `failed` 재확인에서 거절된 행은 이와 달리 그 자리에서 `failed` 로 마감한다([재시도 전제와 재시도 턴 시작](#재시도-전제와-재시도-턴-시작)). claim 이 성공한 뒤 크래시가 나도 새 행이 `running` 으로 남는다. 그 뒤의 재배달은 claim 에 실패해 버려지기 때문이다. 두 경우의 남은 행은 [부팅 복구 스캔의 종결된 실행 아래 남은 노드 실행 행 정리](CLE-EXEC-RECOVERY.md#종결된-실행-아래-남은-노드-실행-행) 가 닫는다. 행의 `started_at` 이 30분을 넘으면 `failed` 로 바꾼다. claim 이 성공한 뒤의 예외는 턴에 들어가기 전이든 턴 도중이든 `closeRowIfRunning` 이 바로 닫는다.
6. **재시도 턴의 설정 표현식 재평가**: 재시도 턴은 노드 설정의 `{{ }}` 표현식을 가능한 만큼 다시 평가해 조작 필드(`llmConfigId`·`maxTurns` 등)를 일반 dispatch 와 맞춘다. `_retryState` 는 턴 직전 `_resumeState` 스냅샷에서 나와 원래 노드 입력이 없으므로 `$input.*` 는 풀리지 않는다. 되살린 컨텍스트에서 `$node`·`$var`·`$thread`·`$execution`·`$now` 만 풀린다. 재평가에 실패하면 원본 설정으로 돌아가므로 정적 설정은 영향이 없다. `output.config` 설정 에코는 항상 원본(`rawConfig` 고정 스냅샷)이고 재평가 값은 실행에만 쓴다.
7. 재시도 턴을 마친 노드 이후의 그래프 진행은 일반 `completed` 노드와 같다. 순환 안이면 순환에 다시 들어간다([실행 엔진 개요와 그래프 순회](CLE-EXEC-ENGINE.md)). 서브 워크플로우 안의 노드면 그 서브 워크플로우의 나머지 노드를 돌린 뒤 바깥 그래프로 이어 간다([서브 워크플로우 안의 노드](#서브-워크플로우-안의-노드)).

### 재시도 전제와 재시도 턴 시작

- **실행이 `failed` 일 때만 재시도한다**: 이 조건을 두 번 확인한다.
  - 명령 시점: `retryLastTurn` 이 `_retryState` 를 소비하기 전에 실행을 읽는다. `failed` 가 아니거나 `finishedAt` 이 비어 있으면 `INVALID_EXECUTION_STATE` 로 거절한다. `finishedAt` 이 빈 `failed` 실행은 같은 실행의 다른 재시도 턴이 도는 중이다(아래 실행 단위 claim). 새 행을 만들지 않고 `_retryState` 도 소비하지 않는다.
  - 워커 진입 시점: `applyRetryLastTurn` 이 배달 claim 뒤 실행을 다시 읽는다. 명령과 워커 사이에 실행이 `failed` 에서 벗어났으면 새 행을 `failed` 로 마감하고 `node.failed` 를 낸 뒤 작업을 버린다. 같은 실행의 다른 재시도 턴이 park 했거나 실행이 취소된 경우다. 실행은 건드리지 않는다. 새 행 마감은 조건부 UPDATE(`status = 'running'`)라 이미 닫힌 행이면 이벤트도 내지 않는다.
- 이 확인은 재시도 턴이 살아 있는 본 흐름과 같은 실행에서 함께 도는 것을 막는다.
  - 노드가 에러로 끝나도 그 노드나 호출 노드의 에러 포트로 이어지면 실행은 `failed` 가 아니다(`running`·`waiting_for_input`·`completed`). 이때 [다시 시도] 버튼이 보여도 재시도는 거절된다.
  - 재개 턴의 에러는 `port: 'error'` 여도 그 노드의 에러 포트로 잇지 않는다. 실행이 `failed` 로 끝나면 재시도 대상이다([재개 턴 에러 마감](CLE-EXEC-STATE-TURNFAIL.md#적용-범위)).
  - [Parallel 노드](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL.md) 의 병렬 분기 안에서 실패했고 `errorPolicy` 가 `continue` 면 다른 분기가 도는 동안 실행은 `running` 이라 거절된다. 다른 정책에서는 모든 분기가 끝난 뒤에 실행이 `failed` 가 되므로 재시도 턴이 형제 분기와 겹치지 않는다.
- **SOP 에이전트 노드는 실행 단위 claim 전에 그래프를 읽는다**: 다시 돌릴 턴에 `out_of_scope` 포트의 연결 여부를 넘겨야 하기 때문이다([턴 맥락](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#턴-맥락)).
  - 읽지 못하면 새 행을 `failed` 로 마감하고 `node.failed` 를 낸 뒤 작업을 버린다. 실행은 건드리지 않는다. 소비한 `_retryState` 는 되살리지 않으므로 그 턴은 다시 재시도할 수 없다.
  - 실행 단위 claim 은 실행의 옛 실패 필드를 비운다. 그래프를 읽지 못해도 실행이 그대로 남게 claim 보다 먼저 읽는다.
  - 노드가 든 워크플로우의 그래프에서 읽는다. 서브 워크플로우 안의 노드도 자기 그래프의 연결 여부를 받는다.
- **실행 단위 claim**: 워커 진입 확인을 통과하면 같은 실행의 재시도 턴을 하나만 들여보내는 조건부 UPDATE 를 한다. affected=1 인 재시도만 턴에 들어간다.

  ```sql
  UPDATE execution SET finished_at = NULL, error = NULL, duration_ms = NULL
   WHERE id = :id AND status = 'failed' AND finished_at IS NOT NULL
  ```

  - 표지는 `finished_at` 이다. `failed` 로 끝나는 전이는 언제나 `finished_at` 을 함께 쓰므로 비어 있는 `failed` 실행은 재시도 턴이 도는 중이다. 새 컬럼과 마이그레이션이 없다.
  - 진 쪽은 실행을 건드리지 않는다. 새 행만 `failed` 로 마감하고 `node.failed` 를 낸 뒤 작업을 버린다. 실행 컨텍스트를 만들기 전에 거절하므로 이긴 쪽의 인스턴스 로컬 컨텍스트도 건드리지 않는다.
  - 이긴 턴이 다시 실패로 끝나면 `finished_at` 이 다시 채워져 같은 실행의 다른 재시도를 받는다. park 하거나 `completed` 로 끝나면 실행이 `failed` 가 아니라 거절된다.
  - 이긴 쪽이 턴 중에 크래시하면 실행은 `failed` 이고 `finished_at` 이 빈 채로 남아 같은 실행의 재시도가 모두 거절된다. 부팅 복구 스캔은 이 실행을 재구동하지 않고 [종료 시각과 에러를 채워 닫는다](CLE-EXEC-RECOVERY-LEFTOVER.md#멈춘-재시도-턴의-실행). 그 전에도 중지는 받는다.
- **재시도 턴을 시작할 때 옛 실패 필드를 비운다**: 실행 단위 claim 이 DB 의 `error`·`finishedAt`·`durationMs` 를 비우고 워커는 메모리의 실행 엔티티에서도 비운다. 재시도 턴 끝의 전이(`failed → running` 또는 `failed → waiting_for_input`)가 빈 값을 함께 저장한다. 그래서 재시도 턴이 park 하거나 그래프를 이어 도는 동안 실행에 옛 에러와 종료 시각이 남지 않고, 다시 종결할 때 옛 `durationMs` 를 그대로 쓰지 않는다.
- **닫은 승인 요청을 다시 연다**: SOP 에이전트 노드가 끝날 때 닫은 승인 요청은 실행 단위 claim 과 같은 트랜잭션에서 닫기 전 상태로 되돌린다. 규칙은 [SOP 승인 요청 「재시도로 다시 열기」](../CLE-SOP/CLE-SOP-APPROVAL.md#재시도로-다시-열기) 가 정한다.
- **예외가 나면 새 행을 마감한다**: 배달 claim 뒤의 예외는 모두 그 자리에서 마감한다. 실행 단위 claim 을 얻기 전에 났으면 새 행만 `failed` 로 마감하고 `node.failed` 를 낸 뒤 작업을 버린다. 실행은 건드리지 않는다. 얻은 뒤에 났으면 턴에 들어가기 전이어도 재시도 턴의 예외와 같이 마감한다. 재시도 턴에서 예외가 났는데 새 행이 아직 `running` 이면 조건부 UPDATE(`status = 'running'`)로 새 행을 `failed`(취소로 끝났으면 `cancelled`)로 마감하고 노드 종결 이벤트를 낸다. 그다음 실행을 마감한다. 턴 끝 전이가 거절돼 난 예외도 같다. 턴 안에서 이미 마감한 행은 조건에 걸리지 않아 덮지 않는다. 호출 노드의 새 행이 남아 있으면 안쪽부터 같은 방법으로 마감한다.

### 서브 워크플로우 안의 노드

동기로 부른 서브 워크플로우 안의 노드를 재시도하면 그 노드를 부른 워크플로우 호출 노드를 따라 맨 바깥 그래프까지 이어 간다. 입력 대기 뒤 재개와 같은 `driveCalledFrames` 가 맡는다([중첩 서브 워크플로우 재개](CLE-EXEC-RECOVERY-REHYDRATE.md#중첩-서브-워크플로우-재개)).

- **호출 경로**: 새 행에서 `parent_node_execution_id` 를 따라 올라가며 호출 노드를 찾는다. `resume_call_stack` 은 실행을 마감할 때 비우므로 쓰지 않는다.
- **거절**: 부모 사슬에 워크플로우 호출 노드가 아닌 행이 끼었거나(병렬 분기에서 부르면 Parallel 행이 낀다), 노드나 호출 노드가 컨테이너 본문에 있거나, 행이나 노드가 지워졌으면 이어 갈 수 없다. 실행 단위 claim 전에 확인해 새 행을 `failed` 로 마감하고 `node.failed` 를 낸 뒤 작업을 버린다. 실행은 건드리지 않는다. 컨테이너 본문과 병렬 분기에서 부른 서브 워크플로우에는 `_retryState` 가 생기지 않으므로([본문 제약](CLE-EXEC-CONTAINER.md#본문-제약)) 이 규칙이 생기기 전의 행만 여기 걸린다. 부모 사슬에 호출 노드가 없고 노드가 실행의 워크플로우에 있으면 맨 바깥 그래프의 노드라 걸리지 않는다.
- **호출 깊이**: 실패한 턴을 저장할 때 엔진이 `_retryState.callDepth` 에 호출 깊이를 적는다. 이 값이 실행의 재귀 깊이와 찾은 호출 경로의 길이를 더한 값과 다르면 위와 같이 거절한다. 값이 없는 옛 행은 견주지 않는다.
- **호출 노드의 새 행**: 실행 단위 claim 을 얻고 실행 컨텍스트를 되살린 뒤 호출 노드마다 `running` 행을 새로 만든다. 옛 `failed` 행은 그대로 둔다. 새 행끼리 부모로 잇고 재시도할 노드의 새 행도 그 아래로 옮긴다. 명령이 거절되거나 작업을 버리면 만들지 않는다. 호출의 시간은 [0 부터 다시 센다](../CLE-NODE-FLOW/CLE-NODE-SUBWF-TIMEOUT.md#마지막-턴-재시도).
- **마감**: 서브 워크플로우가 끝나면 호출 노드의 새 행을 `completed` 로 닫는다. 재시도 턴이 다시 실패하면 호출 노드의 에러 포트로 보낸다([워크플로우 호출 노드](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#실행-로직)). 턴이 다시 입력을 기다리면 호출 노드의 새 행은 `running` 으로 두고 다음 재개가 닫는다.
- 앞선 실패 때 호출 노드의 에러 포트 뒤 노드가 이미 돌았어도 따로 막지 않는다. 전제는 맨 바깥 노드의 재시도와 같다.

### 재시도 턴 중 취소

- 재시도 턴이 도는 동안 도착한 취소는 **진행 중인 턴을 바로 끊지 않는다**. 깨울 메모리 코루틴이 없기 때문이다.
- 취소 **기록은 늦어지지 않는다**. 턴이 도는 동안 실행은 `failed` 이고 `finished_at` 이 비어 있다. `stop()` 은 이 상태도 `running`·`pending` 처럼 받아 조건부 UPDATE 로 `cancelled` 와 `finishedAt`·`durationMs` 를 바로 커밋한다. `finished_at` 이 있는 `failed` 실행은 끝난 실행이라 거절한다.
- 재시도 턴은 다음 **턴 경계**의 `assertExecutionNotCancelled` 에서 취소를 보고 끝난다. park 에 닿으면 `cancelParkedExecution` 의 `status = WAITING_FOR_INPUT` 가드가 짝 노드 실행까지 `cancelled` 로 표시한다.
- park 없이 그 턴에서 끝나도 취소가 우선한다. 종결 경로가 모두 조건부 UPDATE(`status IN (비종결)`)를 거치므로 이미 `cancelled` 인 행은 `completed`·`failed` 로 덮이지 않고 종결 이벤트도 나가지 않는다. 취소 시각(`finishedAt`·`durationMs`)은 `stop()` 이 쓴 값이 기준이다. 가드 규칙은 [노드 취소](CLE-EXEC-CANCEL.md) 에 있다.

## 미결 사항

없다.

## 구현 위치

- `codebase/backend/src/modules/execution-engine/retry-turn.service.ts` (재진입 `applyRetryLastTurn` · `admitReentry`, 포트 연결 여부 `loadOutOfScopePort`, 호출 경로 `loadCallPath`, 호출 노드의 새 행 `openCallRows`, 바깥 그래프 진행 `resumeCallersAfterRetry`, 새 행 마감 `closeRowIfRunning`)
- `codebase/backend/src/modules/execution-engine/retry-call-path.ts` (호출 경로 판정)
- `codebase/backend/src/modules/execution-engine/execution-engine.service.ts` (`driveCalledFrames`)
- `codebase/backend/src/nodes/ai/ai-agent/ai-turn-executor.ts` (`buildMultiTurnFinalOutput`)
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-retry.ts` (`buildSopRetryState`)

## Rationale

### 재시도 가능한 에러로 끝나면 `_retryState` 를 남긴다

재시도 가능한 에러(HTTP 429·5xx·네트워크 타임아웃)로 끝날 때의 처리 두 안 가운데 상태 `ended` 와 `port: 'error'` 는 그대로 두고 `_retryState` 를 함께 싣는 안을 골랐다.

- **새 상태 `waiting_for_retry` 를 두는 안 기각**: 입력 대기 계열을 넓히는 일이라 흐름 지시 계약이 다른 노드까지 번지고 포트 활성화 모델과의 정합도 다시 따져야 해 스펙 범위가 커진다.
- 고른 안은 `ended` 와 `port: 'error'` 의 뜻을 그대로 두므로 에러 포트 뒤 노드(알림 등)의 의미가 바뀌지 않는다. 재시도 가능 여부는 `output.error.details.retryable` 하나로 충분히 전달되고 재시도는 에러 라우팅 뒤의 별도 사용자 행동(`execution.retry_last_turn`)으로 들어온다.
- `_retryState` 는 `_resumeState` 처럼 표현식에 노출하지 않고 자격 증명을 뺀다. TTL(기본 60분)이 사실상 재시도 상한이다.

### 재시도를 받는 노드는 `_retryState` 를 만드는 노드다

결정일: 2026-12-19

명령 처리는 노드 종류를 가리지 않고 `_retryState` 만 본다. SOP 에이전트도 재시도 가능한 에러로 재개 턴이 끝나면 이 상태를 남긴다(2026-12-11). 그래서 대상을 노드별로 적고 앞 결정의 「재시도 가능한 에러」 목록은 AI 에이전트의 기준으로 한정한다.

- **SOP 에이전트는 턴 전체를 다시 돌린다.** 남기는 상태가 턴 전 체크포인트라 턴의 처음부터 다시 시작한다. 다시 도는 생성 · 수정 호출은 같은 실행 키를 써서 실행기가 중복 실행을 막는다([SOP 에이전트 노드 — 실행 「재시도」](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#재시도)).
- **정보 추출기는 넣지 않는다.** 재개 턴의 LLM 호출 실패를 턴 결과로 돌려줘 노드 실행이 `completed` 로 끝난다([재개 턴 에러 마감](CLE-EXEC-STATE-TURNFAIL.md#정보-추출기는-llm-호출-실패를-턴-결과로-돌려준다)).

### `failed → running` 마지막 턴 재시도 전이를 둔다 (옛 "park 도달 후 발효" 철회)

결정일: 2026-07-28

마지막 턴 재시도가 실제로 실행될 때의 전이다. 재시도 턴이 끝난 뒤 그래프를 이어 돌리려면 실행이 `running` 이어야 하므로 `failed → running` 을 더했다. 전이는 턴이 끝날 때 한다. 기각한 새 상태 `waiting_for_retry` 와는 무관한 경로이고 입력을 기다리지 않고 새 행을 바로 구동한다는 점에서 재개 흐름과도 다르다. 일반 노드 실패로 번지지 않도록 `allowRetryReentry` opt-in 으로만 허용한다.

처음에는 "재진입이 park 없이 끝나면 취소는 효과 없이 흘려보낸다" 고 적었다. 이후 하류 dispatch 계속, 엔진의 조건 없는 종결 쓰기, 재시도 턴 종결 경로를 모두 "사용자 실행 중지가 사라진다" 는 결함으로 보고 막았다. 그래서 park 도달 여부는 취소가 효과를 내는 조건이 아니다. 반대 내용을 계약으로 남기면 구현이 가드를 되돌릴 근거로 오해할 수 있어 철회했다.

### 마지막 턴 재시도에 배달 단위 claim 을 둔다

결정일: 2026-07-28

재개 진입 claim 은 `waiting_for_input → running` 조건부 전이로 경쟁을 가른다. 마지막 턴 재시도의 대상은 `retryLastTurn` 이 이미 `running` 으로 만든 새 행이라 이 전이가 성립하지 않는다. 그래서 이 유형만 claim 에서 빠져 있었고 대신 `applyRetryLastTurn` 첫머리의 `status !== RUNNING → 버림` 검사가 멱등 가드로 쓰였다.

그 검사는 원자적이지 않았다. `findOneBy` 다음 `if` 로 가르는 방식은 확인과 실행 사이에 창을 남겨 BullMQ stalled 재배달, `CONTINUATION_WORKER_CONCURRENCY` 상향, 여러 인스턴스 환경에서 두 배달이 모두 통과할 수 있었다. 그러면 잠금 없는 인스턴스 로컬 실행 컨텍스트를 함께 써 대화 상태가 망가지고 LLM 호출과 뒤의 도구(Cafe24·MakeShop·MCP 등 실제 부수 효과)가 두 번 실행된다.

행을 만드는 단계의 원자성만으로는 모자란다. `retryLastTurn` 은 원본 행의 `outputData._retryState` 를 JSONB `-` 로 원자 소비하며 행을 만들므로 행은 한 번만 생긴다. 하지만 재개 큐의 작업 배달 횟수는 이것과 별개다. 작업 ID 가 `${executionId}:${nodeExecutionId}:${seq}` 로 발행마다 달라 BullMQ 중복 제거도 걸리지 않는다. 그래서 만든 행을 한 번만 구동하게 하는 claim 이 따로 필요하다.

**대가(의도한 교환)**: 크래시로 멈춘 턴의 BullMQ 재배달까지 막힌다. 형제 재개 명령도 재개 진입 claim(`claimResumeEntry`)으로 같은 성질을 받아들이고 그 복구는 부팅 복구 스캔이 맡는다. 그러나 이 2차 claim(`claimSpawnedRetryRow`) 경로에서는 실행이 이미 `failed` 라 스캔의 재구동이 닿지 않고 버린 새 행이 `running` 으로 남을 수 있다([재진입](#마지막-턴-재시도-재진입) 5항).

그래도 버리는 편이 옳다. 살아 있는 작업을 두 번 돌리는 것이 이론상의 남은 행보다 늘 더 나쁘다. 마지막 턴 재시도만 claim 을 만들지 않으면 "중복 실행 0" 보장이 그 유형에서만 거짓이 된다.

2026-11-12 갱신: 버린 새 행과 claim 뒤 턴 진입 전 크래시로 남은 행은 [부팅 복구 스캔의 종결된 실행 아래 남은 노드 실행 행 정리](CLE-EXEC-RECOVERY.md#종결된-실행-아래-남은-노드-실행-행) 가 30분 뒤 `failed` 로 닫는다. 30분은 노드 실행 행의 `started_at` 으로 잰다. 실행이 이미 종결된 행에만 적용하므로 크래시로 멈춘 `running` 세그먼트를 재구동하게 하면서(2026-07-04) 폐기한 실행 단위 30분 일괄 실패와 대상이 다르다. 결정 경위는 [끝난 실행에 남은 상태 정리](CLE-EXEC-RECOVERY-LEFTOVER.md)에 있다. 턴 진입 전의 일반 예외는 2026-12-26 부터 [그 자리에서 마감한다](#배달-claim-뒤의-예외는-그-자리에서-마감한다).

### 재시도 전에 실행 `failed` 를 두 번 확인한다

결정일: 2026-11-06

**문제**: 재시도 명령은 `_retryState` 만 보고 실행 상태는 보지 않았다. 에러 포트로 흐름이 이어졌거나 병렬 분기의 다른 분기가 아직 돌아 실행이 `running` 인데도 재시도 턴이 시작됐다. 재시도 턴은 같은 실행의 본 흐름과 함께 `node.*` 이벤트를 내고, 턴 끝에서 `running → waiting_for_input` 같은 일반 전이로 본 흐름의 상태를 덮을 수 있었다. 실행이 `completed` 였다면 턴 끝 전이가 거절돼 새 행이 `running` 으로 남았다. 또 재시도 턴 동안 실행에는 앞선 실패의 `error`·`finishedAt`·`durationMs` 가 그대로 있었고 다시 종결할 때 옛 `durationMs` 를 다시 썼다.

**결정**: 명령 시점과 워커 진입 시점에 실행이 `failed` 인지 확인한다. 워커 진입 확인을 통과하면 옛 실패 필드를 비운다. 재시도 턴이 예외로 끝나면 `running` 으로 남은 새 행을 조건부로 마감한다.

- 명령 시점 확인은 사용자에게 바로 `INVALID_EXECUTION_STATE` 를 돌려주고 `_retryState` 를 남긴다. 이것만 두면 명령과 워커 사이에 실행이 바뀌는 창이 남는다.
- 워커 진입 확인은 그 창을 닫는다. 이것만 두면 명령은 성공 ack 를 받고 `_retryState` 도 소비된 뒤에 재시도 턴이 버려져 사용자가 다시 시도할 수 없다.
- 두 확인을 함께 둬도 명령과 워커 사이에 실행이 바뀌면 같은 일이 생긴다. 이 창은 대부분 같은 실행의 재시도끼리 겹칠 때 생긴다. 2026-11-19 에 실행 단위 claim 을 더하면서 거절된 새 행의 `node.failed` 로 알리게 했다([같은 실행의 재시도는 실행 단위 claim 으로 하나만 들인다](#같은-실행의-재시도는-실행-단위-claim-으로-하나만-들인다)).
- 거절 코드는 새로 만들지 않는다. [WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md) 과 [큐 워커와 동시 실행 제한](CLE-EXEC-WORKER.md) 가 이미 `execution.retry_last_turn` 의 기대 상태를 `failed` 로 두고 이 코드를 쓴다.
- 이 결정으로 [재시도 가능한 에러로 끝나면 `_retryState` 를 남긴다](#재시도-가능한-에러로-끝나면-_retrystate-를-남긴다) 에서 정한 별도 사용자 행동(`execution.retry_last_turn`)은 실행이 `failed` 인 경우로 한정된다.
- 옛 필드는 재시도 턴 시작 때 실행 엔티티에서 비우고 턴 끝 전이가 함께 저장하게 한다. 모든 전이가 함께 쓰는 `updateExecutionStatus` 의 SET 절을 재시도 전용으로 바꾸는 방법은 다른 전이까지 영향이 넓어 택하지 않았다.

### 같은 실행의 재시도는 실행 단위 claim 으로 하나만 들인다

결정일: 2026-11-19

**문제**: 같은 실행 안 서로 다른 노드 실행(예: 병렬 분기 둘이 모두 재시도 가능한 에러로 실패)의 재시도가 거의 동시에 들어오면 둘 다 명령 시점과 워커 진입 시점에 실행 `failed` 를 봤다. 재시도 턴이 끝날 때까지 실행은 `failed` 였기 때문이다. 배달 claim 은 새 행 단위라 둘을 가르지 않는다. 인스턴스가 여럿이거나 `CONTINUATION_WORKER_CONCURRENCY` 를 올리면 두 턴이 함께 돌았다. 한 쪽이 끝나며 실행 컨텍스트를 지우면 다른 쪽의 컨텍스트도 사라졌고, 턴 끝 전이가 서로의 상태를 덮었다.

**결정**: 워커 진입 확인 뒤 `finished_at` 을 표지로 쓰는 조건부 UPDATE 로 실행 단위 claim 을 한다. 진 쪽은 실행을 건드리지 않고 새 행만 마감한 뒤 물러난다. 명령 시점에도 `finished_at` 이 빈 `failed` 실행을 거절해 형제 재시도의 `_retryState` 가 헛되이 소비되지 않게 한다. 거절된 새 행은 `node.failed` 로 알려 클라이언트가 재시도 대기 표시를 풀게 한다.

- **턴 끝 전이에 가드를 더하는 안 기각**: 턴 끝에서 거르면 두 턴의 LLM 호출과 도구 실행(실제 부수 효과)이 이미 두 번 일어난 뒤다. 턴에 들어가기 전에 갈라야 한다.
- **새 컬럼으로 claim 을 표시하는 안 기각**: 마이그레이션이 필요하다. `failed` 로 끝나는 전이가 늘 `finished_at` 을 쓰므로 비어 있는 `finished_at` 만으로 "재시도 턴이 도는 중" 을 나타낼 수 있다. 재시도 턴 시작 때 비우던 값이라 쓰는 지점도 늘지 않는다.
- **거절을 알리는 방법**: 예전처럼 이벤트 없이 새 행만 마감하면 클라이언트의 재시도 대기 표시가 꺼지지 않는다. 거절 전용 이벤트를 새로 두는 안은 이벤트 목록과 클라이언트 핸들러를 늘려서 택하지 않았다. 행 마감을 알리는 기존 `node.failed` 를 쓴다. 새 행은 `node.started` 없이 바로 `node.failed` 로 끝나는데, 클라이언트는 `nodeExecutionId` 로 행을 찾고 없으면 결과 행을 새로 더하므로 짝이 없어도 처리된다.
- **대가**: 이긴 쪽이 턴 중에 크래시하면 표지가 남아 같은 실행의 재시도가 모두 거절된다. 남은 새 행과 실행은 부팅 복구 스캔이 닫는다([멈춘 재시도 턴의 실행](CLE-EXEC-RECOVERY-LEFTOVER.md#멈춘-재시도-턴의-실행)).

### 재시도 턴의 설정 표현식을 다시 평가하되 설정 에코는 원본으로 둔다

재시도 턴의 조작 필드가 일반 dispatch 와 다르면 같은 노드가 경로에 따라 다른 모델이나 최대 턴 수로 돈다. 그래서 가능한 만큼 다시 평가한다. 설정 에코를 원본으로 두는 것은 [노드 핸들러 계약](CLE-EXEC-HANDLER.md) 의 원본 설정 노출 결정을 따른 것이다. 두 가지를 함께 지켜 같은 입력의 재현성과 설정·출력의 직교성을 모두 보존한다.

### 재개 턴의 에러는 에러 포트로 잇지 않고 재시도 대상으로 둔다

결정일: 2026-12-04

[재시도 가능한 에러로 끝나면 `_retryState` 를 남긴다](#재시도-가능한-에러로-끝나면-_retrystate-를-남긴다) 의 "에러 포트 뒤 노드(알림 등)의 의미가 바뀌지 않는다" 와 "재시도는 에러 라우팅 뒤의 별도 사용자 행동" 은 첫 진입 턴의 에러처럼 에러 포트로 흐름이 이어지는 경우를 말한다. 입력 대기에서 재개된 턴이 에러로 끝나면 엔진은 `port: 'error'` 여도 에러 포트로 흐름을 잇지 않고 실행을 `failed` 로 마감한다([재개 턴 에러 마감](CLE-EXEC-STATE-TURNFAIL.md#적용-범위)). 그래서 재개 턴에서는 에러 포트 뒤 노드가 돌지 않고, 실행이 [재시도 전제](#재시도-전제와-재시도-턴-시작)를 채워 재시도 대상이 된다. 앞 결정의 문장은 그때의 서술로 남긴다.

2026-12-25 부터 이어받은 메시지로 돌리는 첫 턴도 재개 턴과 같이 다룬다([첫 턴](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#첫-턴)).

### 배달 claim 뒤의 예외는 그 자리에서 마감한다

결정일: 2026-12-26

턴에 들어가기 전에 DB 조회 같은 일이 실패하면 새 행이 부팅 스캔까지 `running` 으로 보였다. 재배달은 배달 claim 에 실패해 버려지므로 예외를 다시 던져도 얻는 것이 없다. 그래서 그 자리에서 마감하고 `node.failed` 로 알린다.

- 그래프와 호출 경로는 실행 단위 claim 전에 읽는다. claim 은 `finished_at` 을 비우므로 뒤에 읽다 실패하면 실행까지 다시 마감해야 한다. 앞에서 읽으면 새 행만 닫으면 된다.
- 소비한 `_retryState` 는 되살리지 않는다. 되살리면 배달 claim 이 막은 중복 배달이 다시 턴에 들어갈 수 있다. 그 턴을 다시 시도할 수 없는 것은 받아들인다.
- 실행 단위 claim 이 예외로 끝나면 이겼는지 알 수 없다. 다른 재시도가 도는 중일 수 있어 실행은 건드리지 않는다.

### 서브 워크플로우 안 노드의 재시도도 바깥 그래프까지 이어 간다

결정일: 2026-12-26

전에는 재시도 뒤 실행의 워크플로우 그래프에서만 다음 노드를 찾았다. 서브 워크플로우 안의 노드는 그 그래프에 없어 나머지 노드가 돌지 않은 채 실행이 `completed` 로 끝났다. 같은 노드가 입력 대기 뒤 재개에서는 바깥까지 이어 가므로 재시도도 같은 길을 쓴다.

- **호출 노드도 새 행을 만든다**: 재진입 1항과 같은 규칙이다. 옛 `failed` 행을 `running` 으로 되돌리는 안은 기각했다. 앞선 실패의 기록이 지워지고 노드 실행의 `failed` 행은 전이시키지 않는다는 규칙이 깨진다.
- **컨테이너와 병렬 분기 한가운데로는 이어 가지 않는다**: 회차와 분기 상태를 저장하지 않아 다시 들어갈 수 없다.
- **호출 깊이를 적어 둔다**(2026-12-31, NERV Task `CLE-T-0PKK78`): 호출 노드가 지워지면 부모 링크가 비어 사슬이 짧아진다. 남은 사슬만 보면 그 사실을 알 수 없다. 실행 문맥 일부만 비우고 잇는 안은 기각했다. 엉뚱한 그래프로 이어질 수 있다.
- **다시 실패하면 호출 노드의 에러 포트로 보낸다**: 대기 뒤 재개와 [같은 규칙](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#재개한-호출의-실패도-같은-에러-출력으로-보낸다)이다. 에러 연결선이 있으면 실행이 `failed` 로 끝나지 않아 더 재시도할 수 없다. 앞서 돈 에러 처리 노드가 다시 돌거나 성공 경로와 함께 돌 수 있다. 에러 처리를 연결한 쪽의 결과를 따른다.

