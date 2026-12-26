-- V178: procedure_book.shared_template_id 부분 인덱스 — 게시 거두기의 SET NULL
--
-- 근거: NERV CLE-SOP-TEMPLATE 「`procedure_book` 에 더하는 컬럼」, CLE-PLAT-DATA-INDEX 「원칙」. 구현 Task CLE-T-KTPH58.
--
-- 게시를 거두면 그 템플릿으로 만든 절차집을 찾아 shared_template_id 를 비운다. 공유 템플릿으로 만들지 않은 절차집은 이
-- 인덱스에 없다.
--
-- 비-트랜잭션(executeInTransaction=false, 동봉 .conf)이다. CREATE/DROP INDEX CONCURRENTLY 는 트랜잭션 블록 안에서
-- 실행할 수 없다. 앞의 DROP 은 앞선 실패가 남긴 invalid 인덱스를 치운다. IF NOT EXISTS 는 이름만 보므로 이 DROP 이
-- 없으면 다시 돌려도 invalid 인덱스가 그대로 남는다(migrations/README.md §5, CLE-ENG-MIGRATION 규칙 13).
DROP INDEX CONCURRENTLY IF EXISTS idx_procedure_book_shared_template_id;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_procedure_book_shared_template_id
  ON procedure_book (shared_template_id)
  WHERE shared_template_id IS NOT NULL;

-- DOWN(수동 롤백 참고. Flyway 가 자동으로 실행하지 않는다): DROP INDEX CONCURRENTLY IF EXISTS idx_procedure_book_shared_template_id;
