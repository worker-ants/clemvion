-- V170: SOP 도구가 부른 워크플로우의 실행 표시와 호출 기록 (2/2: 기존 행을 검증한다)
--
-- NERV CLE-SOP-TOOL-CALL 「호출 기록 (sop_tool_call)」. NERV Task CLE-T-H04HYM. V169 와 한 쌍이다.
--
-- VALIDATE 는 SHARE UPDATE EXCLUSIVE 만 잡으므로 검증하는 동안 읽기와 쓰기가 막히지 않는다. V169 와 한 파일에 두면 V169 의
-- ACCESS EXCLUSIVE 를 쥔 채 테이블을 읽게 되어 나눴다. 기존 행은 모두 integration_id 만 있어서 검증에 걸리는 행은 없다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE sop_tool_call VALIDATE CONSTRAINT chk_sop_tool_call_target_kind;

-- DOWN: 검증 표시만 바꾸므로 되돌릴 것이 없다. 되돌리려면 V169 의 DOWN 만 실행한다.
