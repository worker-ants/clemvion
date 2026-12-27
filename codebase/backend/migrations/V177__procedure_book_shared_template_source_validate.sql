-- V177: V176 이 NOT VALID 로 더한 FK 의 기존 행을 검증한다
--
-- 근거: NERV CLE-PLAT-DATA-INDEX Rationale. 구현 Task CLE-T-KTPH58. V176 과 한 쌍이다.
--
-- VALIDATE 는 SHARE UPDATE EXCLUSIVE 만 잡으므로 검증하는 동안 읽기와 쓰기가 막히지 않는다. FK 검증은 가리키는 쪽
-- procedure_book_shared_template 에 ROW SHARE 를 더 잡는다. 여기서 실패해도 V176 의 FK 는 새 행에 그대로 걸려 있다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE procedure_book VALIDATE CONSTRAINT fk_procedure_book_shared_template_id;

-- DOWN: 검증 표시만 바꾸므로 되돌릴 것이 없다. 되돌리려면 V176 의 DOWN 만 실행한다.
