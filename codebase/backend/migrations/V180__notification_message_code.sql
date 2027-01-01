-- V180: 알림에 문구 코드와 문구에 끼울 값을 남긴다
--
-- 근거: NERV CLE-OBS-NOTIFY-INBOX 「화면 문구」 · 「Notification」. 구현 Task CLE-T-18ZV7W.
--
-- 초대 알림의 제목과 본문을 화면이 현재 언어로 고르게 한다. 초대 알림에만 값을 넣고 다른 유형은 NULL 이다. 이미 저장된
-- 초대 알림에는 끼울 값이 따로 없어서 채우지 않는다. 화면은 NULL 이면 title · message 를 그대로 보인다.
--
-- 잠금: 기본값 없는 NULL 컬럼이라 행을 다시 쓰지 않는다. notification 에 ACCESS EXCLUSIVE 가 잡힌다. 3초 넘게 기다리면
-- 바뀐 것 없이 실패하고 다시 돌리면 된다. LOCAL 이라 다음 파일에 남지 않는다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE notification
  ADD COLUMN message_code VARCHAR(100),
  ADD COLUMN message_params JSONB;

-- DOWN: (DESTRUCTIVE — 초대 알림의 문구 코드와 끼울 값이 사라져 그 알림은 영문 원문으로 보인다)
--   앱을 먼저 옛 버전으로 되돌린 뒤 실행한다.
--   SET LOCAL lock_timeout = '3s';
--   ALTER TABLE notification DROP COLUMN message_code, DROP COLUMN message_params;
