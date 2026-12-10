-- V160: sop_tool_call — SOP 도구 실행기의 쓰기 호출 기록(실행 키 원장)
--
-- 근거: NERV CLE-SOP-TOOL-CALL 「호출 기록 (sop_tool_call)」 · 「보내기 전」 · 「보낸 뒤」 · 「대상 잠금」,
-- CLE-PLAT-DATA-FK 「FK 삭제 동작」, CLE-PLAT-DATA-INDEX. 구현 Task CLE-T-M8YBBM.
--
-- 쓰기 계약의 주 호출을 보내기 전에 실행 키(action_key)로 started 행을 넣어 커밋하고, 끝나면 결과로 끝맺는다.
-- 같은 실행 키로 다시 부르면 이 행을 보고 다시 보내지 않는다. 턴 체크포인트와 다른 트랜잭션이라 보낸 뒤 프로세스가 죽어도 남는다.
--
-- FK:
--   - execution_id 는 CASCADE 다. 실행을 지우면 기록도 지운다.
--   - workspace_id 에는 FK 를 두지 않는다. 워크스페이스를 지우면 워크플로우와 실행을 거쳐 함께 지워진다.
--   - integration_id 에는 FK 를 두지 않는다. 통합을 지워도 기록과 값이 남는다.
-- target_key 는 대상 잠금(CLE-T-VXAXDN)이 쓴다. 이 마이그레이션은 열과 부분 인덱스만 둔다.

CREATE TABLE sop_tool_call (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    execution_id UUID NOT NULL REFERENCES execution(id) ON DELETE CASCADE,
    action_key TEXT NOT NULL,
    target_key TEXT,
    contract_id VARCHAR(200) NOT NULL,
    service VARCHAR(20) NOT NULL,
    operation VARCHAR(500) NOT NULL,
    integration_id UUID NOT NULL,
    state VARCHAR(20) NOT NULL,
    output JSONB,
    error_code VARCHAR(64),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    CONSTRAINT chk_sop_tool_call_state
        CHECK (state IN ('started', 'succeeded', 'not_executed', 'unknown')),
    -- 「보내기 전」의 실행 키 조회. 같은 실행 키를 동시에 넣으면 먼저 넣은 쪽만 남는다.
    CONSTRAINT uq_sop_tool_call_workspace_action_key
        UNIQUE (workspace_id, action_key)
);

-- 실행을 지울 때 CASCADE 가 이 테이블 전체를 읽지 않게 한다.
CREATE INDEX idx_sop_tool_call_execution
    ON sop_tool_call (execution_id);

-- 대상 잠금의 조회와 잠금 시간이 지난 started 기록을 unknown 으로 바꾸는 갱신. 끝맺은 기록과 대상 키가 없는 기록은 넣지 않는다.
CREATE INDEX idx_sop_tool_call_target_lock
    ON sop_tool_call (workspace_id, target_key, started_at)
    WHERE target_key IS NOT NULL AND state IN ('started', 'unknown');

-- DOWN: (DESTRUCTIVE — 데이터 손실 동반)
-- DROP TABLE IF EXISTS sop_tool_call;
