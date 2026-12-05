-- V159: procedure_book · procedure_book_version — SOP 에이전트의 절차집과 그 승인 버전
--
-- 근거: NERV CLE-SOP-BOOK 「저장 구조」, CLE-PLAT-DATA-FK 「FK 삭제 동작」, CLE-PLAT-DATA-INDEX. 구현 Task CLE-T-NNR2FB.
--
-- procedure_book 은 절차집마다 한 행이고 초안 정의(draft)를 한 벌 담는다. 초안을 바꿀 때마다 draft_revision 이 1 오르고
-- 저장 요청의 expectedRevision 과 견주어 겹쳐 쓰기를 막는다(409 PROCEDURE_BOOK_REVISION_CONFLICT).
-- procedure_book_version 은 승인 때 한 행씩 쌓이고 고치지 않는다. 최신 승인 버전은 version 이 가장 큰 행이라 포인터를 두지 않는다.
--
-- FK:
--   - workspace_id · procedure_book_id 는 CASCADE 다. 워크스페이스나 절차집을 지우면 함께 지운다.
--   - 사용자 FK(created_by · updated_by · approved_by)는 NO ACTION 이다. 사용자 행을 지우지 않는 정책이라 인덱스를 두지 않는다
--     (CLE-PLAT-DATA-INDEX 의 사용자 FK 결정과 같다).
--   - embedding_config_id 에는 FK 를 걸지 않는다. 모델 설정을 지워도 버전에 적힌 값이 남아야 한다.
-- 임베딩은 jsonb 라 벡터 인덱스를 두지 않는다.

CREATE TABLE procedure_book (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    description TEXT,
    draft JSONB NOT NULL,
    draft_revision INTEGER NOT NULL DEFAULT 1 CHECK (draft_revision >= 1),
    template_key VARCHAR(64),
    created_by UUID NOT NULL REFERENCES "user"(id),
    updated_by UUID NOT NULL REFERENCES "user"(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 목록의 기본 정렬(수정 시각 내림차순)과 워크스페이스 삭제 CASCADE 가 함께 쓴다.
CREATE INDEX idx_procedure_book_workspace_updated
    ON procedure_book (workspace_id, updated_at DESC);

CREATE TABLE procedure_book_version (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    procedure_book_id UUID NOT NULL REFERENCES procedure_book(id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version >= 1),
    definition JSONB NOT NULL,
    compiled JSONB NOT NULL,
    services TEXT[] NOT NULL DEFAULT '{}',
    warnings JSONB NOT NULL DEFAULT '[]',
    embedding_config_id UUID NOT NULL,
    embedding_model VARCHAR(200) NOT NULL,
    concept_embeddings JSONB NOT NULL,
    procedure_embeddings JSONB NOT NULL,
    guide_embeddings JSONB NOT NULL,
    source_revision INTEGER NOT NULL,
    note VARCHAR(500),
    approved_by UUID NOT NULL REFERENCES "user"(id),
    approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- 절차집별 버전 번호 유일성. 버전 목록 · 단건 조회와 절차집 삭제 CASCADE 가 이 인덱스를 쓴다.
    CONSTRAINT uq_procedure_book_version_book_version
        UNIQUE (procedure_book_id, version)
);
