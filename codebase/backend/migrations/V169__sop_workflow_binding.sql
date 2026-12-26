-- V169: SOP 도구가 부른 워크플로우의 실행 표시와 호출 기록 (1/2: 열을 더하고 새 CHECK 를 NOT VALID 로 건다)
--
-- NERV CLE-EXEC-AWAIT 「시작」 · 「버려진 자식 실행」, CLE-SOP-TOOL-CALL 「호출 기록 (sop_tool_call)」. NERV Task CLE-T-H04HYM.
--
-- 1) execution.caller_node_execution_id: 부른 쪽이 결과를 기다리는 자식 실행에만 채우는 표시다. 부팅 복구 스캔이 이 표시가 있는
--    실행을 다시 돌리지 않고 닫는다. FK 를 두지 않는다. 부른 노드 실행이 지워질 때 SET NULL 이면 표시가 사라져 버려진 자식이 다시
--    돌고, CASCADE 면 자식의 기록이 함께 사라진다.
-- 2) sop_tool_call: 워크플로우 바인딩의 쓰기에는 통합이 없다. integration_id 를 비울 수 있게 하고 부른 워크플로우를
--    called_workflow_id 에 적는다. integration_id 와 같은 이유로 FK 가 없다. 둘 중 하나만 값이 있다.
--
-- V170 과 한 쌍이다. 이 파일은 CHECK 를 NOT VALID 로 걸고 V170 은 VALIDATE 만 한다(migrations/README.md §1). 새로 쓰는 행은
-- 이 파일부터 검사를 받으므로 V170 이 실패해도 앱은 동작한다. 옛 앱이 쓰는 행은 integration_id 만 채우므로 CHECK 를 지킨다.
--
-- 잠금: 두 테이블의 ACCESS EXCLUSIVE 가 커밋할 때까지 잡힌다. 기본값 없는 열을 더하고 NOT VALID 로 걸어 기존 행을 읽지
-- 않는다. 잠금을 3초 넘게 기다리면 파일 전체가 바뀐 것 없이 실패하고 다시 돌리면 된다. LOCAL 이라 다음 파일에 남지 않는다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE execution
  ADD COLUMN caller_node_execution_id UUID;

COMMENT ON COLUMN execution.caller_node_execution_id IS
  '부른 쪽이 결과를 기다리는 자식 실행에만 채운다. 부른 노드 실행의 ID 이고 FK 는 없다. NULL 이면 기다리는 쪽이 없는 실행이다.';

ALTER TABLE sop_tool_call
  ALTER COLUMN integration_id DROP NOT NULL,
  ADD COLUMN called_workflow_id UUID,
  ADD CONSTRAINT chk_sop_tool_call_target_kind
    CHECK (num_nonnulls(integration_id, called_workflow_id) = 1) NOT VALID;

-- DOWN: 앱만 옛 버전으로 되돌릴 때는 실행하지 않는다. 옛 앱은 새 열을 읽지 않고 쓰지 않아 그대로 동작한다. 다만 옛 앱의 부팅
--   복구 스캔은 표시를 보지 않으므로 30분 넘게 「실행 중」으로 남은 자식을 다시 돌린다. 되돌리기 전에 아래 SELECT 로 확인한다.
--   SELECT id, workflow_id, status, started_at FROM execution
--     WHERE caller_node_execution_id IS NOT NULL AND status IN ('pending', 'running');
--   스키마까지 되돌리면 워크플로우 바인딩의 쓰기 기록이 지워진다(DESTRUCTIVE). 같은 실행 키로 다시 부르면 워크플로우가 한 번 더 돈다.
--   SET LOCAL lock_timeout = '3s';
--   DELETE FROM sop_tool_call WHERE integration_id IS NULL;
--   ALTER TABLE sop_tool_call DROP CONSTRAINT chk_sop_tool_call_target_kind, DROP COLUMN called_workflow_id,
--     ALTER COLUMN integration_id SET NOT NULL;
--   ALTER TABLE execution DROP COLUMN caller_node_execution_id;
