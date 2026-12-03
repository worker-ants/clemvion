import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { countCalls } from '../../../common/__test-utils__/source-scan';

/**
 * 채팅 채널 프로바이더 클라이언트(`providers/<프로바이더>/<프로바이더>-client.ts`)는 실패 문장을
 * 공용 함수 `describeClientFailure`(`client-failure.ts`)로만 만든다. 그 함수가 그 호출에 쓴 봇 토큰을
 * 지운다(NERV Task `CLE-T-H0GF4K` · `CLE-T-7SV4PQ`).
 *
 * 그래서 이 가드는 두 가지만 본다. 클라이언트가 공용 함수를 부르고, `replaceKnownSecret` 을 직접
 * 부르지 않는다. 새 프로바이더 클라이언트도 디렉터리만 생기면 같은 규칙을 받는다. 실패 경로가 늘어도
 * 표를 고칠 필요가 없다.
 *
 * 동작은 클라이언트별 spec(실제 fetch 오류 원문으로 반환값 · 로그에 토큰이 없음을 단언)과
 * `client-failure.spec.ts` 가 지킨다. 어댑터의 `fetch(`(Slack `response_url`)는 봇 토큰을 쓰지 않아
 * 대상이 아니다. 주석 속 언급은 세지 않는다(`countCalls`).
 */
describe('프로바이더 클라이언트 — 실패 문장은 공용 함수로만 만든다', () => {
  const root = __dirname;
  const providers = readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => existsSync(join(root, name, `${name}-client.ts`)))
    .sort();

  it('클라이언트를 찾는다(디렉터리 구조가 바뀌어 0개가 되면 이 가드는 아무것도 보지 않는다)', () => {
    expect(providers).toEqual(
      expect.arrayContaining(['discord', 'slack', 'telegram']),
    );
  });

  it.each(providers)(
    '%s — describeClientFailure 를 쓰고 replaceKnownSecret 을 직접 부르지 않는다',
    (name) => {
      const src = readFileSync(join(root, name, `${name}-client.ts`), 'utf8');
      expect(countCalls(src, 'fetch')).toBeGreaterThan(0);
      expect(countCalls(src, 'describeClientFailure')).toBeGreaterThan(0);
      expect(countCalls(src, 'replaceKnownSecret')).toBe(0);
    },
  );
});
