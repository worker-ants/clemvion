-- V168: integration.auth_type CHECK 에 'none' 을 더한다 (2/2: 기존 행을 검증한다)
--
-- NERV CLE-INT-DATA-ENTITY 「Integration」. NERV Task CLE-T-BR5WZN. V167 과 한 쌍이다.
--
-- VALIDATE 는 SHARE UPDATE EXCLUSIVE 만 잡으므로 검증하는 동안 읽기와 쓰기가 막히지 않는다. V167 과 한 파일에 두면 V167 의
-- ACCESS EXCLUSIVE 를 쥔 채 테이블을 읽게 되어 나눴다. 새 목록이 옛 목록보다 넓어서 검증에 걸리는 행은 없다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE integration VALIDATE CONSTRAINT integration_auth_type_check;

-- DOWN: 검증 표시만 바꾸므로 되돌릴 것이 없다. 되돌리려면 V167 의 DOWN 만 실행한다.
