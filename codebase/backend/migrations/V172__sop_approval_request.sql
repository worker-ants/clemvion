-- V172: sop_approval_request — SOP 에이전트가 담당자의 결정을 기다리는 승인 요청
--
-- 근거: NERV CLE-SOP-APPROVAL-DATA 「sop_approval_request」 · 「상태」, CLE-PLAT-DATA-FK 「FK 삭제 동작」 · 「범위 참조의 DB 제약」,
-- CLE-PLAT-DATA-INDEX 「인덱스 목록」.
--
-- 고객 요청 승인의 정본은 재개 체크포인트이고 이 테이블에는 담당자의 목록과 결정에 필요한 사본만 있다. 절차집의 승인 버전
-- (procedure_book_version)과 다른 승인이다. id 는 실행 · 노드 · 요청 건 · 보류 action 으로 계산한 UUID 라 기본값을 두지 않는다.
--
-- FK:
--   - procedure_book_id · workspace_id 는 V162 의 UNIQUE (id, workspace_id) 를 가리키는 복합 FK 다. 다른 워크스페이스의
--     절차집을 가리키는 행은 DB 가 막는다.
--   - execution_id · node_execution_id 는 CASCADE 다. 실행을 지우면 승인 요청도 지워진다.
--   - decided_by 는 NO ACTION 이다. 사용자 행은 지우지 않고 익명으로 바꾼다.
--
-- 잠금: 새 테이블이라 기존 행을 검증하지 않는다. FK 를 만들 때 execution · node_execution · procedure_book · "user" 에
-- SHARE ROW EXCLUSIVE 가 잡힌다. 3초 넘게 기다리면 바뀐 것 없이 실패하고 다시 돌리면 된다. LOCAL 이라 다음 파일에 남지 않는다.
SET LOCAL lock_timeout = '3s';

CREATE TABLE sop_approval_request (
    id UUID PRIMARY KEY,
    execution_id UUID NOT NULL,
    node_execution_id UUID NOT NULL,
    procedure_book_id UUID NOT NULL,
    workspace_id UUID NOT NULL,
    book_version INTEGER NOT NULL,
    node_id VARCHAR(64) NOT NULL,
    case_id VARCHAR(64) NOT NULL,
    action_id VARCHAR(64) NOT NULL,
    action JSONB NOT NULL,
    approver_role VARCHAR(16) NOT NULL,
    dry_run BOOLEAN NOT NULL,
    status VARCHAR(16) NOT NULL,
    -- 승인한 action 을 실행하기 직전에 채운다. 닫는 쪽은 비어 있을 때만 not_applied 를 적는다.
    action_started_at TIMESTAMPTZ,
    result VARCHAR(16),
    close_reason VARCHAR(32),
    expires_at TIMESTAMPTZ NOT NULL,
    notified_at TIMESTAMPTZ,
    decided_by UUID,
    decided_at TIMESTAMPTZ,
    memo VARCHAR(500),
    customer_message VARCHAR(500),
    applied_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_sop_approval_request_action_key
        UNIQUE (execution_id, node_id, case_id, action_id),
    CONSTRAINT sop_approval_request_status_check
        CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'closed')),
    CONSTRAINT sop_approval_request_result_check
        CHECK (result IN ('executed', 'failed', 'unknown', 'not_run', 'not_applied')),
    CONSTRAINT sop_approval_request_close_reason_check
        CHECK (close_reason IN
               ('customer_cancelled', 'version_changed', 'session_ended', 'execution_ended')),
    CONSTRAINT sop_approval_request_approver_role_check
        CHECK (approver_role IN ('editor', 'admin')),
    CONSTRAINT sop_approval_request_decided_check
        CHECK (status NOT IN ('approved', 'rejected')
               OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
    CONSTRAINT sop_approval_request_closed_check
        CHECK (close_reason IS NULL OR status = 'closed'),
    CONSTRAINT sop_approval_request_customer_message_check
        CHECK (customer_message IS NULL OR status = 'rejected'),
    CONSTRAINT sop_approval_request_unexecuted_result_check
        CHECK (status NOT IN ('rejected', 'expired') OR result IS NULL OR result = 'not_applied'),
    CONSTRAINT sop_approval_request_action_started_check
        CHECK (action_started_at IS NULL OR status = 'approved'),
    CONSTRAINT fk_sop_approval_request_execution_id
        FOREIGN KEY (execution_id) REFERENCES execution(id) ON DELETE CASCADE,
    CONSTRAINT fk_sop_approval_request_node_execution_id
        FOREIGN KEY (node_execution_id) REFERENCES node_execution(id) ON DELETE CASCADE,
    CONSTRAINT fk_sop_approval_request_procedure_book_id
        FOREIGN KEY (procedure_book_id, workspace_id)
        REFERENCES procedure_book(id, workspace_id) ON DELETE CASCADE,
    CONSTRAINT fk_sop_approval_request_decided_by
        FOREIGN KEY (decided_by) REFERENCES "user"(id) ON DELETE NO ACTION
);

-- 목록, 절차집 삭제 전 확인과 삭제 연쇄.
CREATE INDEX idx_sop_approval_request_procedure_book_id
    ON sop_approval_request (procedure_book_id, workspace_id, created_at DESC);

-- 시한 만료.
CREATE INDEX idx_sop_approval_request_pending_expires_at
    ON sop_approval_request (expires_at)
    WHERE status = 'pending';

-- 대화에 반영하지 않은 결정과 만료.
CREATE INDEX idx_sop_approval_request_unapplied
    ON sop_approval_request (updated_at)
    WHERE applied_at IS NULL AND result IS NULL
      AND status IN ('approved', 'rejected', 'expired');

-- 노드 실행 삭제 연쇄.
CREATE INDEX idx_sop_approval_request_node_execution_id
    ON sop_approval_request (node_execution_id);

-- DOWN: (DESTRUCTIVE — 승인 요청과 담당자의 결정 기록이 사라진다. 기다리던 대화는 결정도 만료도 받지 못한다)
-- DROP TABLE IF EXISTS sop_approval_request;
