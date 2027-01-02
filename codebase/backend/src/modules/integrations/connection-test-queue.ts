import { HttpException, HttpStatus } from '@nestjs/common';
import pLimit from 'p-limit';

/**
 * 프로세스 안에서 동시에 도는 연결 테스트의 상한. transport 테스터(mcp · email · database · http · webhook), entity tester
 * (`registerEntityTester`, 지금은 Cafe24 · MakeShop), MCP 도구 목록 조회(`listMcpTools`)가 한 줄을 함께 쓴다.
 *
 * 연결 테스트는 사용자가 적은 host 를 `dns.lookup` 으로 푼다(SSRF 가드 · 드라이버 · `fetch`). `dns.lookup` 은 libuv
 * 스레드풀(기본 4)을 쓰고 중간에 끊을 수 없다. 이 상한은 같은 풀을 쓰는 다른 작업(`fs` · `crypto` · `zlib`)에 스레드를
 * 남기려는 것이다. 늘 절반이 남는다고 보장하지는 않는다. `@Throttle` 은 요청 속도만 묶고 동시 개수는 묶지 않는다.
 * 응답을 먼저 끊는 타임아웃으로는 안 된다. 스레드는 lookup 이 끝날 때까지 잡혀 있다(`node:24-alpine`(musl)에서 응답 없는
 * 네임서버로 실측 5.0초 뒤 `EAI_AGAIN`, 2026-09-19).
 *
 * 슬롯을 잡는 시간의 상한:
 * - Database: 가드 lookup(5) + 연결(10) + 쿼리(10) + 닫기(1) = 약 26초
 * - Email: 가드 lookup(5) + 연결부터 로그인까지(`SMTP_TEST_TOTAL_TIMEOUT_MS`, 20) = 약 25초
 * - HTTP: 가드 lookup(5) + 리다이렉트 체인 전체에 걸린 신호(10) + 신호가 끝나기 직전에 시작한 홉 가드 lookup(5) = 약 20초
 * - 웹훅: 리다이렉트를 따라가지 않아 가드 lookup(5) + 신호(10) = 약 15초
 * - MCP 연결 테스트: 가드 lookup(5) + 연결(10) + 도구 목록(10) + 닫기(1) = 약 26초. 연결 수 한도에 걸리면 그 대기가 더해진다
 * - MCP 도구 목록: `MCP_CALL_TIMEOUT_MS`(기본 30) + 닫기(1) = 약 31초. 환경 변수로 늘리면 그만큼 길어진다
 *
 * Cafe24 · MakeShop 의 entity tester 에는 이런 시간 상한이 없다. 토큰 갱신 대기와 401 뒤의 재시도가 차례로 더해지고, 같은
 * 통합의 다른 호출이 끝나기를 기다리기도 한다.
 *
 * 지금의 entity tester 둘은 호스트가 `*.cafe24api.com` · `connect.makeshop.co.kr` 로 고정이라 이 위험이 없다. 확장점으로
 * 들어오는 테스터가 사용자 host 를 받을 수 있어서 기본적으로 같은 상한에 묶는다.
 */
export const CONNECTION_TEST_MAX_CONCURRENCY = 2;

/**
 * 사용자 한 명이 한꺼번에 걸어 둘 수 있는 연결 테스트 수(도는 것 + 줄 선 것). 넘는 요청은 줄을 세우지 않고 바로 거절한다.
 *
 * 슬롯 둘이 도는 동안 둘이 더 기다릴 수 있는 4다. 사용자 host 를 부르는 테스트는 기본 설정에서 길어야 약 31초라서
 * ({@link CONNECTION_TEST_MAX_CONCURRENCY}) 한 명이 몫을 다 채워도 4 ÷ 2 × 31초 = 약 62초면 비고, 다른 사용자가 그 사람
 * 때문에 더 기다리는 시간도 거기까지다. Cafe24 · MakeShop 테스트는 더 걸릴 수 있다. 상한이 없으면 분당 20회까지 계속 쌓인다.
 *
 * 2로 줄이지 않는 이유는 화면을 벗어나도 서버의 테스트는 끝까지 돌기 때문이다. 느린 서버를 시험하다 값을 고쳐 다시 누르면
 * 앞 테스트가 아직 자리를 잡고 있다.
 */
export const CONNECTION_TEST_MAX_PER_USER = 4;

/**
 * 연결 테스트가 서는 줄. 사용자별 수는 이 프로세스 안에서만 센다. 지키려는 것이 프로세스마다 하나인 스레드풀이라 인스턴스
 * 사이에서 합치지 않는다.
 */
export class ConnectionTestQueue {
  private readonly limit = pLimit(CONNECTION_TEST_MAX_CONCURRENCY);
  /** 사용자 id → 도는 것과 줄 선 것의 수. 0 이 되면 지운다. */
  private readonly perUser = new Map<string, number>();

  /** @throws HttpException 429 `RATE_LIMITED`. 사용자의 몫이 찼다. `task` 는 부르지 않는다. */
  async run<T>(userId: string, task: () => Promise<T>): Promise<T> {
    const held = this.perUser.get(userId) ?? 0;
    if (held >= CONNECTION_TEST_MAX_PER_USER) {
      throw new HttpException(
        {
          code: 'RATE_LIMITED',
          message:
            'Too many connection tests in progress. Wait for one to finish and try again.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.perUser.set(userId, held + 1);
    try {
      return await this.limit(task);
    } finally {
      const left = (this.perUser.get(userId) ?? 1) - 1;
      if (left > 0) this.perUser.set(userId, left);
      else this.perUser.delete(userId);
    }
  }
}
