-- V162: 알림 규칙에 SOP 유형 둘과 절차집 참조를 더한다(기존 행 검증은 V163)
--
-- 근거: NERV CLE-OBS-NOTIFY-RULES 「AlertRule」, CLE-PLAT-DATA-FK 「FK 삭제 동작」, CLE-PLAT-DATA-INDEX Rationale.
-- 구현 Task CLE-T-4ZCVS4.
--
-- V163 과 한 쌍이다. 이 파일은 스키마를 바꾸고 FK 와 CHECK 를 NOT VALID 로 더한다. V163 은 VALIDATE 만 한다.
-- 새로 쓰는 행은 이 파일부터 검사를 받는다. V163 이 실패해도 이 상태로 앱이 동작한다.
--
-- 바꾸는 것:
--   1) procedure_book 에 (id, workspace_id) UNIQUE. 아래 복합 FK 의 참조 대상이다. id 가 PK 라 유일성은 이미 참이다.
--      테이블이 작아 CONCURRENTLY 로 나누지 않는다(1만 행에서 13.75 ms, 2026-12-25 실측).
--   2) alert_rule.procedure_book_id 와 복합 FK. 비어 있으면 워크스페이스 전체가 대상이다. 다른 워크스페이스의 절차집은
--      DB 가 막는다. 절차집을 지우면 그 절차집으로 좁힌 규칙도 지운다(CASCADE).
--   3) alert_rule 유형 CHECK 를 다섯 값으로, notification 유형 CHECK 를 열두 값으로 바꾼다. 알림 유형은
--      alert_<규칙 유형> 이라 둘을 함께 바꾼다. 허용 값을 늘리기만 하므로 기존 행이 어길 수 없다.
--
-- 잠금: ALTER TABLE 마다 ACCESS EXCLUSIVE 가 커밋할 때까지 잡힌다. NOT VALID 라 기존 행을 읽지 않는다. 잠금을 3초 넘게
-- 기다리면 파일 전체가 바뀐 것 없이 실패하고 다시 돌리면 된다. LOCAL 이라 다음 파일에 남지 않는다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE procedure_book
  ADD CONSTRAINT uq_procedure_book_id_workspace_id UNIQUE (id, workspace_id);

ALTER TABLE alert_rule
  ADD COLUMN procedure_book_id UUID,
  ADD CONSTRAINT fk_alert_rule_procedure_book_id FOREIGN KEY (procedure_book_id, workspace_id)
    REFERENCES procedure_book (id, workspace_id) ON DELETE CASCADE NOT VALID,
  DROP CONSTRAINT alert_rule_type_check,
  ADD CONSTRAINT alert_rule_type_check CHECK (type IN (
    'failure_rate',
    'duration',
    'llm_cost',
    'sop_violation',
    'sop_tool_failure_rate'
  )) NOT VALID;

ALTER TABLE notification
  DROP CONSTRAINT notification_type_check,
  ADD CONSTRAINT notification_type_check CHECK (type IN (
    'execution_failed',
    'background_failed',
    'schedule_failed',
    'integration_expired',
    'integration_action_required',
    'marketplace_update',
    'team_invite',
    'alert_failure_rate',
    'alert_duration',
    'alert_llm_cost',
    'alert_sop_violation',
    'alert_sop_tool_failure_rate'
  )) NOT VALID;

-- DOWN: 앱을 먼저 옛 버전으로 되돌린 뒤 실행한다. V163 은 검증 표시만 바꾸므로 되돌릴 것이 없고 이 절만 실행한다.
--   새 유형의 행이 남아 있으면 옛 CHECK 를 검증할 수 없어 먼저 지운다. SOP 규칙과 이미 쌓인 SOP 알림이 함께 사라진다.
--   알림은 평가 때 만든 사본이고 같은 위반은 통계 화면의 SOP 탭과 sop_trace_event 에 남는다. 규칙은 되살릴 수 없으므로
--   필요하면 아래 DELETE 전에 따로 뽑아 둔다.
--   SET LOCAL lock_timeout = '3s';
--   DELETE FROM notification WHERE type IN ('alert_sop_violation', 'alert_sop_tool_failure_rate');
--   DELETE FROM alert_rule WHERE type IN ('sop_violation', 'sop_tool_failure_rate');
--   ALTER TABLE notification DROP CONSTRAINT notification_type_check, ADD CONSTRAINT notification_type_check CHECK (type IN (
--     'execution_failed', 'background_failed', 'schedule_failed', 'integration_expired', 'integration_action_required',
--     'marketplace_update', 'team_invite', 'alert_failure_rate', 'alert_duration', 'alert_llm_cost')) NOT VALID;
--   ALTER TABLE alert_rule DROP CONSTRAINT alert_rule_type_check,
--     ADD CONSTRAINT alert_rule_type_check CHECK (type IN ('failure_rate', 'duration', 'llm_cost')) NOT VALID,
--     DROP COLUMN procedure_book_id;   -- 복합 FK 도 함께 지워진다
--   ALTER TABLE procedure_book DROP CONSTRAINT uq_procedure_book_id_workspace_id;
--   -- 커밋한 뒤 별도 트랜잭션에서
--   ALTER TABLE notification VALIDATE CONSTRAINT notification_type_check;
--   ALTER TABLE alert_rule VALIDATE CONSTRAINT alert_rule_type_check;
