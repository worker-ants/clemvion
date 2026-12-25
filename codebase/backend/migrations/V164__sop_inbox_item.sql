-- V164: sop_inbox_item — SOP 보강함의 처리 기록
--
-- 근거: NERV CLE-SOP-INBOX 「sop_inbox_item」, CLE-PLAT-DATA-FK 「FK 삭제 동작」 · 「범위 참조의 DB 제약」.
-- 구현 Task CLE-T-QD1FF9.
--
-- 항목은 sop_trace_event 의 unmatched 행이다. 이 테이블에는 사람이 상태를 바꿨거나 임베딩을 계산했거나 다시 분류한
-- 항목의 행만 있다. 고객이 보낸 글은 옮겨 적지 않는다.
--
-- FK:
--   - trace_event_id 에는 FK 를 두지 않는다. 추적 행은 실행을 지울 때만 지워지고 그때 execution_id FK 로 이 행도 함께
--     지워진다. 추적 행마다 이 테이블을 찾는 검사를 붙이지 않는다.
--   - procedure_book_id · workspace_id 는 V162 의 UNIQUE (id, workspace_id) 를 가리키는 복합 FK 다. 다른 워크스페이스의
--     절차집을 가리키는 행은 DB 가 막는다.
--   - status_changed_by 는 NO ACTION 이다. 사용자 행은 지우지 않고 익명으로 바꾼다.
--
-- 잠금: 새 테이블이라 기존 행을 검증하지 않는다. FK 를 만들 때 execution · procedure_book · "user" 에
-- SHARE ROW EXCLUSIVE 가 잡힌다. 3초 넘게 기다리면 바뀐 것 없이 실패하고 다시 돌리면 된다. LOCAL 이라 다음 파일에 남지 않는다.
SET LOCAL lock_timeout = '3s';

CREATE TABLE sop_inbox_item (
    trace_event_id BIGINT PRIMARY KEY,
    execution_id UUID NOT NULL,
    procedure_book_id UUID NOT NULL,
    workspace_id UUID NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'new',
    dismiss_reason VARCHAR(500),
    status_changed_by UUID,
    status_changed_at TIMESTAMPTZ,
    -- 임베딩 모델마다 길이가 달라 차원을 정하지 않는다. 길이가 다른 벡터끼리는 견주지 않는다.
    embedding vector,
    embedding_config_id UUID,
    embedding_model VARCHAR(200),
    result VARCHAR(32),
    result_reason VARCHAR(32),
    result_version INTEGER,
    result_concept_id VARCHAR(255),
    result_procedure_id VARCHAR(255),
    result_at TIMESTAMPTZ,
    lease_token UUID,
    lease_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT sop_inbox_item_status_check
        CHECK (status IN ('new', 'reviewing', 'resolved', 'dismissed')),
    CONSTRAINT sop_inbox_item_dismiss_reason_check
        CHECK ((status = 'dismissed') = (dismiss_reason IS NOT NULL)),
    CONSTRAINT sop_inbox_item_resolved_result_check
        CHECK (status <> 'resolved'
               OR COALESCE(result IN ('procedure_found', 'undecided'), false)),
    CONSTRAINT fk_sop_inbox_item_execution_id
        FOREIGN KEY (execution_id) REFERENCES execution(id) ON DELETE CASCADE,
    CONSTRAINT fk_sop_inbox_item_procedure_book_id
        FOREIGN KEY (procedure_book_id, workspace_id)
        REFERENCES procedure_book(id, workspace_id) ON DELETE CASCADE,
    CONSTRAINT fk_sop_inbox_item_status_changed_by
        FOREIGN KEY (status_changed_by) REFERENCES "user"(id) ON DELETE NO ACTION
);

-- 실행 삭제 연쇄.
CREATE INDEX idx_sop_inbox_item_execution_id
    ON sop_inbox_item (execution_id);

-- 절차집 삭제 연쇄.
CREATE INDEX idx_sop_inbox_item_procedure_book_id
    ON sop_inbox_item (procedure_book_id, workspace_id);

-- DOWN: (DESTRUCTIVE — 상태 · 제외 사유 · 다시 분류 결과가 사라진다. 항목은 추적 이벤트라 남는다)
-- DROP TABLE IF EXISTS sop_inbox_item;
