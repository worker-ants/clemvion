-- V165: sop_trace_event 의 받지 못한 발화 부분 인덱스 — SOP 보강함 목록
--
-- 근거: NERV CLE-SOP-INBOX 「인덱스와 마이그레이션」, CLE-PLAT-DATA-INDEX 「원칙」. 구현 Task CLE-T-QD1FF9.
--
-- 보강함은 절차집 하나의 unmatched 만 최신순으로 읽는다. 다른 종류의 이벤트를 저장할 때는 이 인덱스가 갱신되지 않는다.
--
-- 비-트랜잭션(executeInTransaction=false, 동봉 .conf)이다. CREATE/DROP INDEX CONCURRENTLY 는 트랜잭션 블록 안에서
-- 실행할 수 없다. 앞의 DROP 은 앞선 실패가 남긴 invalid 인덱스를 치운다. IF NOT EXISTS 는 이름만 보므로 이 DROP 이
-- 없으면 다시 돌려도 invalid 인덱스가 그대로 남는다(migrations/README.md §5, CLE-ENG-MIGRATION 규칙 13).
DROP INDEX CONCURRENTLY IF EXISTS idx_sop_trace_event_unmatched;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sop_trace_event_unmatched
  ON sop_trace_event (workspace_id, book_id, at DESC, id DESC)
  WHERE type = 'unmatched';

-- DOWN(수동 롤백 참고. Flyway 가 자동으로 실행하지 않는다): DROP INDEX CONCURRENTLY IF EXISTS idx_sop_trace_event_unmatched;
