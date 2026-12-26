-- V173: 알림에 고객 요청 승인 유형과 승인 요청 ID 를 더한다(기존 행 검증은 V174)
--
-- 근거: NERV CLE-SOP-APPROVAL-DATA 「알림」, CLE-OBS-NOTIFY 「알림 유형」, CLE-PLAT-DATA-INDEX Rationale.
--
-- V174 와 한 쌍이다. 이 파일은 CHECK 를 NOT VALID 로 더하고 V174 는 VALIDATE 만 한다. 새로 쓰는 행은 이 파일부터 검사를
-- 받는다. V174 가 실패해도 이 상태로 앱이 동작한다.
--
-- 바꾸는 것:
--   1) notification.approval_request_id. 화면이 절차집 ID(resource_id)와 이 값으로 그 요청을 여는 링크를 만든다. FK 는 두지
--      않는다. 승인 요청이 실행과 함께 지워져도 알림은 남는다. 다른 유형의 알림에서는 비어 있다.
--   2) notification 유형 CHECK 를 열세 값으로 바꾼다. 허용 값을 늘리기만 하므로 기존 행이 어길 수 없다.
--
-- 잠금: ACCESS EXCLUSIVE 가 커밋할 때까지 잡힌다. 기본값 없는 컬럼이고 NOT VALID 라 기존 행을 읽거나 고치지 않는다. 잠금을
-- 3초 넘게 기다리면 바뀐 것 없이 실패하고 다시 돌리면 된다. LOCAL 이라 다음 파일에 남지 않는다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE notification
  ADD COLUMN approval_request_id UUID,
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
    'alert_sop_tool_failure_rate',
    'sop_approval_requested'
  )) NOT VALID;

-- DOWN: 앱을 먼저 옛 버전으로 되돌린 뒤 실행한다. V174 는 검증 표시만 바꾸므로 되돌릴 것이 없고 이 절만 실행한다.
--   새 유형의 행이 남아 있으면 옛 CHECK 를 검증할 수 없어 먼저 지운다. 알림은 사본이고 승인 요청은 절차집의 승인 목록에 남는다.
--   SET LOCAL lock_timeout = '3s';
--   DELETE FROM notification WHERE type = 'sop_approval_requested';
--   ALTER TABLE notification DROP CONSTRAINT notification_type_check,
--     DROP COLUMN approval_request_id,
--     ADD CONSTRAINT notification_type_check CHECK (type IN (
--     'execution_failed', 'background_failed', 'schedule_failed', 'integration_expired', 'integration_action_required',
--     'marketplace_update', 'team_invite', 'alert_failure_rate', 'alert_duration', 'alert_llm_cost',
--     'alert_sop_violation', 'alert_sop_tool_failure_rate')) NOT VALID;
--   -- 커밋한 뒤 별도 트랜잭션에서
--   ALTER TABLE notification VALIDATE CONSTRAINT notification_type_check;
