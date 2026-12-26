-- V174: V173 이 NOT VALID 로 더한 알림 유형 CHECK 의 기존 행을 검증한다
--
-- 근거: NERV CLE-PLAT-DATA-INDEX Rationale. V173 과 한 쌍이다.
--
-- VALIDATE 는 SHARE UPDATE EXCLUSIVE 만 잡으므로 검증하는 동안 읽기와 쓰기가 막히지 않는다. V173 과 한 파일에 두면 V173 의
-- ACCESS EXCLUSIVE 를 쥔 채 notification 전체를 읽게 되어 나눴다. 여기서 실패해도 V173 의 제약은 새 행에 그대로 걸려 있다.
-- 원인을 고치고 다시 돌리면 된다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE notification VALIDATE CONSTRAINT notification_type_check;

-- DOWN: 검증 표시만 바꾸므로 되돌릴 것이 없다. 되돌리려면 V173 의 DOWN 만 실행한다.
