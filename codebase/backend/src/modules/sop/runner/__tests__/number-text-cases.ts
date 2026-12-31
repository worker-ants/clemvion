/**
 * 수로 읽는 글의 공유 사례. 웹채팅 · 편집기 테스트도 같은 파일을 읽어서 한쪽 규칙만 바뀌면 그쪽 테스트가 실패한다.
 * 근거: NERV `CLE-SOP-TURN-VALID-CHECK` 「수 표기」.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 이 파일(codebase/backend/src/modules/sop/runner/__tests__/)에서 여섯 단계 위가 codebase/ 다.
const FIXTURE = resolve(
  __dirname,
  '../../../../../../shared-fixtures/sop/number-text.json',
);

export const NUMBER_TEXT_CASES = JSON.parse(readFileSync(FIXTURE, 'utf8')) as {
  accepted: Array<[string, number]>;
  rejected: string[];
};
