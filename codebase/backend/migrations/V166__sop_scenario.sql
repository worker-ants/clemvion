-- V166: sop_scenario · sop_scenario_run · sop_scenario_result — SOP 시나리오 테스트
--
-- 근거: NERV CLE-SOP-SCENARIO 「데이터 모델」 · 「시나리오 실행」, CLE-PLAT-DATA-FK 「FK 삭제 동작」 · 「범위 참조의 DB 제약」,
-- CLE-PLAT-DATA-INDEX 「인덱스 목록」. 구현 Task CLE-T-SQXE4V.
--
-- 시나리오는 절차집에 딸린다. 시나리오 실행은 워크플로우 실행(execution)과 다른 기록이고 서로 가리키지 않는다.
--
-- FK:
--   - sop_scenario · sop_scenario_run 의 procedure_book_id · workspace_id 는 V162 의 UNIQUE (id, workspace_id) 를 가리키는
--     복합 FK 다. 다른 워크스페이스의 절차집을 가리키는 행은 DB 가 막는다. 절차집을 지우면 시나리오와 결과까지 지워진다.
--   - 사용자 FK(created_by · updated_by · requested_by)는 NO ACTION 이다. 사용자 행은 지우지 않고 익명으로 바꾼다.
--   - model_config_id 에는 FK 를 걸지 않는다. 모델 설정을 지워도 어떤 모델로 돌렸는지 남아야 한다.
--
-- 잠금: 새 테이블이라 기존 행을 검증하지 않는다. FK 를 만들 때 procedure_book · "user" 에 SHARE ROW EXCLUSIVE 가 잡힌다.
-- 3초 넘게 기다리면 바뀐 것 없이 실패하고 다시 돌리면 된다. LOCAL 이라 다음 파일에 남지 않는다.
SET LOCAL lock_timeout = '3s';

CREATE TABLE sop_scenario (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    procedure_book_id UUID NOT NULL,
    name VARCHAR(100) NOT NULL,
    definition JSONB NOT NULL,
    -- 고칠 때마다 1 오른다. 저장 요청의 expectedRevision 과 견주어 겹쳐 쓰기를 막는다.
    revision INTEGER NOT NULL DEFAULT 1,
    created_by UUID NOT NULL,
    updated_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT sop_scenario_revision_check
        CHECK (revision >= 1),
    CONSTRAINT fk_sop_scenario_procedure_book_id
        FOREIGN KEY (procedure_book_id, workspace_id)
        REFERENCES procedure_book(id, workspace_id) ON DELETE CASCADE,
    CONSTRAINT fk_sop_scenario_created_by
        FOREIGN KEY (created_by) REFERENCES "user"(id) ON DELETE NO ACTION,
    CONSTRAINT fk_sop_scenario_updated_by
        FOREIGN KEY (updated_by) REFERENCES "user"(id) ON DELETE NO ACTION
);

-- 목록, 절차집 삭제 연쇄.
CREATE INDEX idx_sop_scenario_procedure_book_id
    ON sop_scenario (procedure_book_id, workspace_id);

CREATE TABLE sop_scenario_run (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    procedure_book_id UUID NOT NULL,
    draft_revision INTEGER,
    version INTEGER,
    status VARCHAR(16) NOT NULL DEFAULT 'queued',
    failure_reason VARCHAR(32),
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
    CONSTRAINT sop_scenario_run_target_check
        CHECK ((draft_revision IS NULL) <> (version IS NULL)),
    CONSTRAINT sop_scenario_run_status_check
        CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
    CONSTRAINT sop_scenario_run_failure_reason_check
        CHECK (failure_reason IN
               ('draft_changed', 'embedding_failed', 'timeout', 'interrupted', 'internal_error')),
    CONSTRAINT sop_scenario_run_failed_reason_check
        CHECK ((status = 'failed') = (failure_reason IS NOT NULL)),
    -- 진행 신호가 비면 멈춘 실행을 찾지 못해 「실행 중」으로 남는다.
    CONSTRAINT sop_scenario_run_running_check
        CHECK (status <> 'running' OR (started_at IS NOT NULL AND heartbeat_at IS NOT NULL)),
    CONSTRAINT sop_scenario_run_finished_check
        CHECK ((status IN ('queued', 'running')) = (finished_at IS NULL)),
    CONSTRAINT fk_sop_scenario_run_procedure_book_id
        FOREIGN KEY (procedure_book_id, workspace_id)
        REFERENCES procedure_book(id, workspace_id) ON DELETE CASCADE,
    CONSTRAINT fk_sop_scenario_run_requested_by
        FOREIGN KEY (requested_by) REFERENCES "user"(id) ON DELETE NO ACTION
);

-- 최근 시나리오 실행, 절차집 삭제 연쇄.
CREATE INDEX idx_sop_scenario_run_procedure_book_id
    ON sop_scenario_run (procedure_book_id, workspace_id);

-- 워크스페이스마다 끝나지 않은 시나리오 실행은 하나다. 동시에 온 요청 둘은 여기서 하나만 남는다.
CREATE UNIQUE INDEX uq_sop_scenario_run_workspace_active
    ON sop_scenario_run (workspace_id)
    WHERE status IN ('queued', 'running');

CREATE TABLE sop_scenario_result (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id UUID NOT NULL,
    scenario_id UUID NOT NULL,
    position INTEGER NOT NULL,
    -- 요청 때 고정한 시나리오. 나중에 시나리오를 고쳐도 무엇을 돌렸는지 남는다.
    scenario_revision INTEGER NOT NULL,
    definition JSONB NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    stop_reason VARCHAR(32),
    turns JSONB NOT NULL DEFAULT '[]',
    -- run_id 로 찾는 조회와 시나리오 실행 삭제 연쇄도 이 인덱스를 쓴다.
    CONSTRAINT uq_sop_scenario_result_run_scenario
        UNIQUE (run_id, scenario_id),
    CONSTRAINT sop_scenario_result_status_check
        CHECK (status IN ('pending', 'running', 'passed', 'failed', 'unjudged', 'skipped')),
    CONSTRAINT sop_scenario_result_stop_reason_check
        CHECK (stop_reason IN
               ('tool_value_missing', 'tool_value_invalid', 'decision_target_missing', 'model_error', 'internal_error')),
    CONSTRAINT sop_scenario_result_stopped_check
        CHECK (stop_reason IS NULL OR status = 'failed'),
    CONSTRAINT fk_sop_scenario_result_run_id
        FOREIGN KEY (run_id) REFERENCES sop_scenario_run(id) ON DELETE CASCADE,
    CONSTRAINT fk_sop_scenario_result_scenario_id
        FOREIGN KEY (scenario_id) REFERENCES sop_scenario(id) ON DELETE CASCADE
);

-- 시나리오의 최근 결과, 시나리오 삭제 연쇄.
CREATE INDEX idx_sop_scenario_result_scenario_id
    ON sop_scenario_result (scenario_id);

-- DOWN: (DESTRUCTIVE — 시나리오 · 시나리오 실행 · 결과가 사라진다. 절차집과 다른 테이블은 그대로다)
-- DROP TABLE IF EXISTS sop_scenario_result;
-- DROP TABLE IF EXISTS sop_scenario_run;
-- DROP TABLE IF EXISTS sop_scenario;
