-- V167: integration.auth_type CHECK 에 'none' 을 더한다 (1/2: 새 목록을 NOT VALID 로 건다)
--
-- NERV CLE-INT-DATA-ENTITY 「Integration」, CLE-INT-MCP. NERV Task CLE-T-BR5WZN.
--
-- 서비스 목록과 스펙은 인증 없는 MCP 서버에 'none' 을 허용하는데 V008 의 CHECK 에는 없었다. 그래서 「No Authentication」 으로
-- 만든 MCP 통합은 저장할 때 500 으로 실패했다. 허용값을 늘리기만 하므로 기존 행이 어길 수 없다.
--
-- V168 과 한 쌍이다. 이 파일은 제약을 NOT VALID 로 바꾸고 V168 은 VALIDATE 만 한다(migrations/README.md §1). 새로 쓰는 행은
-- 이 파일부터 검사를 받으므로 V168 이 실패해도 앱은 동작한다.
--
-- 잠금: ACCESS EXCLUSIVE 가 커밋할 때까지 잡힌다. NOT VALID 라 기존 행을 읽지 않는다. 잠금을 3초 넘게 기다리면 파일 전체가
-- 바뀐 것 없이 실패하고 다시 돌리면 된다. LOCAL 이라 다음 파일에 남지 않는다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE integration
  DROP CONSTRAINT integration_auth_type_check,
  ADD CONSTRAINT integration_auth_type_check CHECK (auth_type IN (
    'oauth2',
    'api_key',
    'bearer_token',
    'basic',
    'connection_string',
    'smtp',
    'webhook_outbound',
    'none'
  )) NOT VALID;

-- DOWN: 앱만 옛 버전으로 되돌릴 때는 실행하지 않는다. 옛 앱도 넓어진 제약에서 그대로 동작한다.
--   제약까지 되돌리려면 'none' 행이 없어야 한다. 남아 있으면 VALIDATE 가 실패하고 그 행은 고칠 수도 없다. 통합을 지우면
--   활동 로그도 함께 지워지고 그 통합을 쓰는 노드는 연결을 잃는다. 아래 SELECT 로 먼저 확인하고 통합 화면에서 지운다.
--   SELECT id, workspace_id, name FROM integration WHERE auth_type = 'none';
--   SET LOCAL lock_timeout = '3s';
--   ALTER TABLE integration DROP CONSTRAINT integration_auth_type_check,
--     ADD CONSTRAINT integration_auth_type_check CHECK (auth_type IN (
--       'oauth2', 'api_key', 'bearer_token', 'basic', 'connection_string', 'smtp', 'webhook_outbound')) NOT VALID;
--   -- 커밋한 뒤 별도 트랜잭션에서
--   ALTER TABLE integration VALIDATE CONSTRAINT integration_auth_type_check;
