-- V176: 절차집에 어느 공유 템플릿으로 만들었는지를 남긴다(기존 행 검증은 V177, 인덱스는 V178)
--
-- 근거: NERV CLE-SOP-TEMPLATE 「`procedure_book` 에 더하는 컬럼」, CLE-PLAT-DATA-INDEX Rationale. 구현 Task CLE-T-KTPH58.
--
-- V177 과 한 쌍이다. 이 파일은 컬럼과 NOT VALID FK 를 더하고 V177 은 VALIDATE 만 한다. 새로 쓰는 행은 이 파일부터 검사를
-- 받는다. V177 이 실패해도 이 상태로 앱이 동작한다.
--
-- shared_template_id 는 다른 워크스페이스가 게시한 행을 가리킬 수 있어서 복합 FK 로 막지 않는다. 만들 때 서버가 공유 여부를
-- 확인하고 채운다. 게시를 거두면 이 컬럼만 비고(SET NULL) 만들 때의 이름과 게시 버전은 남는다.
--
-- 잠금: 기본값 없는 NULL 컬럼이라 행을 다시 쓰지 않는다. procedure_book 에 ACCESS EXCLUSIVE, 가리키는 쪽에
-- SHARE ROW EXCLUSIVE 가 잡힌다. NOT VALID 라 기존 행을 읽지 않는다. 3초 넘게 기다리면 바뀐 것 없이 실패하고 다시 돌리면 된다.
-- LOCAL 이라 다음 파일에 남지 않는다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE procedure_book
  ADD COLUMN shared_template_id UUID,
  ADD COLUMN shared_template_name VARCHAR(100),
  ADD COLUMN shared_template_publish_version INTEGER,
  ADD CONSTRAINT fk_procedure_book_shared_template_id FOREIGN KEY (shared_template_id)
    REFERENCES procedure_book_shared_template (id) ON DELETE SET NULL NOT VALID;

-- DOWN: (DESTRUCTIVE — 어느 템플릿의 몇 번째 게시 버전으로 만들었는지가 사라진다. 절차집은 남는다)
--   앱을 먼저 옛 버전으로 되돌린 뒤 실행한다. V177 · V178 이 더한 것은 컬럼과 함께 지워진다.
--   SET LOCAL lock_timeout = '3s';
--   ALTER TABLE procedure_book
--     DROP COLUMN shared_template_id,   -- FK 와 인덱스도 함께 지워진다
--     DROP COLUMN shared_template_name,
--     DROP COLUMN shared_template_publish_version;
