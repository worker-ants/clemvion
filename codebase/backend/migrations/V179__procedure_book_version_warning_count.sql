-- V179: 절차집 승인 버전에 승인 때 남은 경고의 전체 수를 남긴다
--
-- 근거: NERV CLE-SOP-BOOK-DATA 「`procedure_book_version`」, CLE-SOP-BOOK-UI-API 「승인 검증 결과의 한도」. 구현 Task CLE-T-3EXKX8.
--
-- warnings 에는 한도까지만 담으므로 배열의 길이가 전체 수와 다를 수 있다. 이 컬럼을 더하기 전에 승인한 버전은 NULL 로
-- 둔다. 읽는 쪽은 NULL 이면 warnings 의 길이를 전체 수로 쓴다. 승인 버전은 고치지 않으므로 기존 행을 채우지 않는다.
--
-- 잠금: 기본값 없는 NULL 컬럼이라 행을 다시 쓰지 않는다. procedure_book_version 에 ACCESS EXCLUSIVE 가 잡힌다. 3초 넘게
-- 기다리면 바뀐 것 없이 실패하고 다시 돌리면 된다. LOCAL 이라 다음 파일에 남지 않는다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE procedure_book_version
  ADD COLUMN warning_count INTEGER;

-- DOWN: (DESTRUCTIVE — 경고가 한도보다 많았던 버전의 전체 경고 수가 사라진다. 담아 둔 경고는 남는다)
--   앱을 먼저 옛 버전으로 되돌린 뒤 실행한다.
--   SET LOCAL lock_timeout = '3s';
--   ALTER TABLE procedure_book_version DROP COLUMN warning_count;
