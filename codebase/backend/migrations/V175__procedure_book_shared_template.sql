-- V175: procedure_book_shared_template · procedure_book_shared_template_target — SOP 절차집 템플릿 공유
--
-- 근거: NERV CLE-SOP-TEMPLATE 「데이터 모델」, CLE-PLAT-DATA-FK 「FK 삭제 동작」 · 「범위 참조의 DB 제약」.
-- 구현 Task CLE-T-KTPH58.
--
-- 공유 템플릿은 절차집의 승인 버전 하나를 복사한 것이다. 원본 절차집을 고치거나 지워도 바뀌지 않는다. 공유 대상 테이블에는
-- 그 템플릿을 쓸 수 있게 고른 다른 워크스페이스가 한 행씩 있다. 만든 절차집 쪽의 컬럼은 V176 이 더한다.
--
-- FK:
--   - procedure_book_id · workspace_id 는 V162 의 UNIQUE (id, workspace_id) 를 가리키는 복합 FK 다. 다른 워크스페이스의
--     절차집을 원본으로 적은 행은 DB 가 막는다. 원본을 지우면 procedure_book_id 만 비운다. workspace_id 는 그대로다.
--   - workspace_id 는 두 테이블 모두 CASCADE 다. 게시한 워크스페이스를 지우면 템플릿과 공유 대상이, 공유받은 워크스페이스를
--     지우면 그 공유 대상 행이 함께 지워진다.
--   - published_by · shared_by 는 NO ACTION 이다. 사용자 행은 지우지 않고 익명으로 바꾼다. 그래서 인덱스도 두지 않는다.
--
-- 잠금: 새 테이블이라 기존 행을 검증하지 않는다. FK 를 만들 때 workspace · procedure_book · "user" 에
-- SHARE ROW EXCLUSIVE 가 잡힌다. 3초 넘게 기다리면 바뀐 것 없이 실패하고 다시 돌리면 된다. LOCAL 이라 다음 파일에 남지 않는다.
SET LOCAL lock_timeout = '3s';

CREATE TABLE procedure_book_shared_template (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    procedure_book_id UUID,
    name VARCHAR(100) NOT NULL,
    description VARCHAR(500),
    publish_version INTEGER NOT NULL,
    approved_version INTEGER NOT NULL,
    definition JSONB NOT NULL,
    -- 목록이 definition 을 읽지 않도록 게시할 때 함께 계산해 둔다.
    services TEXT[] NOT NULL,
    workflow_labels TEXT[] NOT NULL,
    uses_knowledge_base BOOLEAN NOT NULL,
    published_by UUID NOT NULL,
    published_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT procedure_book_shared_template_publish_version_check
        CHECK (publish_version >= 1),
    CONSTRAINT fk_procedure_book_shared_template_workspace_id
        FOREIGN KEY (workspace_id) REFERENCES workspace(id) ON DELETE CASCADE,
    CONSTRAINT fk_procedure_book_shared_template_procedure_book_id
        FOREIGN KEY (procedure_book_id, workspace_id)
        REFERENCES procedure_book(id, workspace_id) ON DELETE SET NULL (procedure_book_id),
    CONSTRAINT fk_procedure_book_shared_template_published_by
        FOREIGN KEY (published_by) REFERENCES "user"(id) ON DELETE NO ACTION
);

-- 절차집 하나에 공유 템플릿은 하나다. 원본을 지운 템플릿은 여럿일 수 있다. 절차집 삭제의 SET NULL 도 이 인덱스로 찾는다.
CREATE UNIQUE INDEX uq_procedure_book_shared_template_procedure_book_id
    ON procedure_book_shared_template (procedure_book_id)
    WHERE procedure_book_id IS NOT NULL;

-- 게시한 템플릿 목록과 워크스페이스 삭제 연쇄.
CREATE INDEX idx_procedure_book_shared_template_workspace_id_published_at
    ON procedure_book_shared_template (workspace_id, published_at DESC);

CREATE TABLE procedure_book_shared_template_target (
    template_id UUID NOT NULL,
    workspace_id UUID NOT NULL,
    shared_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (template_id, workspace_id),
    CONSTRAINT fk_procedure_book_shared_template_target_template_id
        FOREIGN KEY (template_id) REFERENCES procedure_book_shared_template(id) ON DELETE CASCADE,
    CONSTRAINT fk_procedure_book_shared_template_target_workspace_id
        FOREIGN KEY (workspace_id) REFERENCES workspace(id) ON DELETE CASCADE,
    CONSTRAINT fk_procedure_book_shared_template_target_shared_by
        FOREIGN KEY (shared_by) REFERENCES "user"(id) ON DELETE NO ACTION
);

-- 공유받은 템플릿 목록과 워크스페이스 삭제 연쇄.
CREATE INDEX idx_procedure_book_shared_template_target_workspace_id
    ON procedure_book_shared_template_target (workspace_id);

-- DOWN: (DESTRUCTIVE — 게시한 템플릿과 공유 대상이 모두 사라진다. 이미 만든 절차집은 남는다)
--   V176 의 DOWN 을 먼저 실행한다. procedure_book 의 FK 가 이 테이블을 가리킨다.
-- DROP TABLE IF EXISTS procedure_book_shared_template_target;
-- DROP TABLE IF EXISTS procedure_book_shared_template;
