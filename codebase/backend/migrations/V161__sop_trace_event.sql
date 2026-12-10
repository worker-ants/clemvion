-- V161: sop_trace_event — SOP 추적 이벤트(append-only)
--
-- 근거: NERV CLE-SOP-EVAL-TRACE 「저장 테이블」 · 「저장 시점」, CLE-PLAT-DATA-FK 「FK 삭제 동작」,
-- CLE-PLAT-DATA-INDEX. 구현 Task CLE-T-684HF0.
--
-- 노드가 턴 끝에 체크포인트 · 마지막 노드 출력 · 실패한 노드 실행과 같은 트랜잭션에서 그 턴의 이벤트를 넣는다.
-- 행을 지우는 경로는 실행 삭제의 연쇄 하나뿐이다. 한 턴의 이벤트는 버퍼 순서대로 넣어 id 순서가 생긴 순서와 같다.
--
-- FK:
--   - execution_id 는 CASCADE 다. 실행을 지우면 추적도 지운다.
--   - workspace_id · workflow_id 에는 FK 를 두지 않는다. 지표 범위를 실행과 조인하지 않고 거르려고 옮겨 적은 값이다.
--     워크스페이스나 워크플로우를 지우면 실행을 거쳐 함께 지워진다.
--   - node_execution_id · node_id · book_id 에는 FK 를 두지 않는다. 노드 실행은 실행과 함께 지워지고, 절차집을 지워도
--     추적은 실행이 남아 있는 동안 남는다.

CREATE TABLE sop_trace_event (
    id BIGSERIAL PRIMARY KEY,
    workspace_id UUID NOT NULL,
    workflow_id UUID NOT NULL,
    execution_id UUID NOT NULL,
    node_execution_id UUID NOT NULL,
    node_id UUID NOT NULL,
    session_id UUID NOT NULL,
    turn_index INTEGER NOT NULL,
    case_id VARCHAR(64),
    book_id UUID NOT NULL,
    book_version INTEGER NOT NULL,
    type VARCHAR(32) NOT NULL,
    data JSONB NOT NULL,
    at TIMESTAMPTZ NOT NULL,
    CONSTRAINT fk_sop_trace_event_execution_id
        FOREIGN KEY (execution_id) REFERENCES execution(id) ON DELETE CASCADE
);

-- 실행 상세 탭의 추적 조회. 실행을 지울 때 CASCADE 도 이 인덱스를 쓴다.
CREATE INDEX idx_sop_trace_event_execution_id
    ON sop_trace_event (execution_id, id);

-- 대화 단위 추적 조회.
CREATE INDEX idx_sop_trace_event_session_id
    ON sop_trace_event (session_id, id);

-- 지표 리포트.
CREATE INDEX idx_sop_trace_event_workspace_type_at
    ON sop_trace_event (workspace_id, type, at);

-- DOWN: (DESTRUCTIVE — 데이터 손실 동반)
-- DROP TABLE IF EXISTS sop_trace_event;
