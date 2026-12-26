-- V171: sop_authoring_run — SOP 작성 어시스턴트의 작성 실행
--
-- 근거: NERV CLE-SOP-AUTHOR 「데이터 모델」 · 「작성 실행」, CLE-PLAT-DATA-FK 「FK 삭제 동작」 · 「범위 참조의 DB 제약」,
-- CLE-PLAT-DATA-INDEX 「인덱스 목록」. 구현 Task CLE-T-061X9H.
--
-- 작성 실행은 절차집에 딸린다. 워크플로우 실행(execution)과 다른 기록이고 서로 가리키지 않는다. 원문은 여기에 저장하지
-- 않는다. 제안에 남는 것은 원문에서 확인한 근거 문장뿐이다.
--
-- FK:
--   - procedure_book_id · workspace_id 는 V162 의 UNIQUE (id, workspace_id) 를 가리키는 복합 FK 다. 다른 워크스페이스의
--     절차집을 가리키는 행은 DB 가 막는다. 절차집을 지우면 작성 실행과 제안까지 지워진다.
--   - requested_by 는 NO ACTION 이다. 사용자 행은 지우지 않고 익명으로 바꾼다.
--   - model_config_id 에는 FK 를 걸지 않는다. 모델 설정을 지워도 어떤 모델로 만들었는지 남아야 한다.
--
-- 잠금: 새 테이블이라 기존 행을 검증하지 않는다. FK 를 만들 때 procedure_book · "user" 에 SHARE ROW EXCLUSIVE 가 잡힌다.
-- 3초 넘게 기다리면 바뀐 것 없이 실패하고 다시 돌리면 된다. LOCAL 이라 다음 파일에 남지 않는다.
SET LOCAL lock_timeout = '3s';

CREATE TABLE sop_authoring_run (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    procedure_book_id UUID NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'queued',
    failure_reason VARCHAR(32),
    source_kind VARCHAR(8) NOT NULL,
    source_name VARCHAR(255),
    source_chars INTEGER NOT NULL,
    -- 제안을 만들 때 읽은 초안. 워커가 시작해서 초안을 읽기 전까지 비어 있다.
    draft_revision INTEGER,
    phase VARCHAR(16),
    phase_done INTEGER NOT NULL DEFAULT 0,
    phase_total INTEGER NOT NULL DEFAULT 0,
    proposal JSONB,
    model_config_id UUID NOT NULL,
    model VARCHAR(200) NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    requested_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at TIMESTAMPTZ,
    heartbeat_at TIMESTAMPTZ,
    cancel_requested_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    CONSTRAINT sop_authoring_run_status_check
        CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
    CONSTRAINT sop_authoring_run_failure_reason_check
        CHECK (failure_reason IN
               ('source_expired', 'model_error', 'timeout', 'interrupted', 'internal_error')),
    CONSTRAINT sop_authoring_run_failed_reason_check
        CHECK ((status = 'failed') = (failure_reason IS NOT NULL)),
    CONSTRAINT sop_authoring_run_source_kind_check
        CHECK (source_kind IN ('text', 'md', 'txt', 'pdf')),
    CONSTRAINT sop_authoring_run_phase_check
        CHECK (phase IN ('outlining', 'filling', 'assembling')),
    -- 취소 · 시한 · 실패로 끝난 작성 실행에는 제안이 없다.
    CONSTRAINT sop_authoring_run_proposal_check
        CHECK ((status = 'completed') = (proposal IS NOT NULL)),
    -- 진행 신호가 비면 멈춘 작성 실행을 찾지 못해 「실행 중」으로 남는다.
    CONSTRAINT sop_authoring_run_running_check
        CHECK (status <> 'running' OR (started_at IS NOT NULL AND heartbeat_at IS NOT NULL)),
    CONSTRAINT sop_authoring_run_finished_check
        CHECK ((status IN ('queued', 'running')) = (finished_at IS NULL)),
    CONSTRAINT fk_sop_authoring_run_procedure_book_id
        FOREIGN KEY (procedure_book_id, workspace_id)
        REFERENCES procedure_book(id, workspace_id) ON DELETE CASCADE,
    CONSTRAINT fk_sop_authoring_run_requested_by
        FOREIGN KEY (requested_by) REFERENCES "user"(id) ON DELETE NO ACTION
);

-- 최근 작성 실행, 절차집 삭제 연쇄.
CREATE INDEX idx_sop_authoring_run_procedure_book_id
    ON sop_authoring_run (procedure_book_id, workspace_id, created_at DESC);

-- 절차집마다 끝나지 않은 작성 실행은 하나다. 동시에 온 요청 둘은 여기서 하나만 남는다.
CREATE UNIQUE INDEX uq_sop_authoring_run_procedure_book_active
    ON sop_authoring_run (procedure_book_id)
    WHERE status IN ('queued', 'running');

-- DOWN: (DESTRUCTIVE — 작성 실행과 제안이 사라진다. 절차집과 다른 테이블은 그대로다)
-- DROP TABLE IF EXISTS sop_authoring_run;
