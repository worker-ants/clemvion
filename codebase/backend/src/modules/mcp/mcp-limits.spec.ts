import { type EnvPatch, withEnv } from '../../shared/testing/env';

/**
 * 읽기 한도 설정([CLE-INT-MCP-CONN] 「응답 읽기 한도」). 한도는 모듈을 읽을 때 정해지므로 환경 변수를 바꾼 뒤 모듈을 새로 읽는다.
 */
describe('MCP_MAX_READ_BYTES', () => {
  /** 환경 변수를 적용한 채 부팅했을 때의 읽기 한도와 경고 로그. */
  function boot(env: EnvPatch): { limit: number; warnings: unknown[][] } {
    const booted = { limit: NaN, warnings: [] as unknown[][] };
    const defaults = {
      MCP_MAX_READ_BYTES: undefined,
      MCP_MAX_RESPONSE_BYTES: undefined,
    };
    withEnv({ ...defaults, ...env }, () =>
      jest.isolateModules(() => {
        /* eslint-disable @typescript-eslint/no-require-imports */
        const { Logger } =
          require('@nestjs/common') as typeof import('@nestjs/common');
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation((...args: unknown[]) => {
            booted.warnings.push(args);
          });
        const limits = require('./mcp-limits') as typeof import('./mcp-limits');
        booted.limit = limits.MCP_MAX_READ_BYTES;
        const { McpClientService } =
          require('./mcp-client.service') as typeof import('./mcp-client.service');
        /* eslint-enable @typescript-eslint/no-require-imports */
        new McpClientService();
        warn.mockRestore();
      }),
    );
    return booted;
  }

  it('기본값은 5MB 다', () => {
    expect(boot({})).toEqual({ limit: 5_242_880, warnings: [] });
  });

  it('설정한 값을 쓴다', () => {
    expect(boot({ MCP_MAX_READ_BYTES: '200000' })).toEqual({
      limit: 200_000,
      warnings: [],
    });
  });

  it.each<[string, EnvPatch, number]>([
    ['읽기 한도를 작게 설정한 경우', { MCP_MAX_READ_BYTES: '1000' }, 102_400],
    [
      '결과 한도를 읽기 한도의 기본값보다 크게 설정한 경우',
      { MCP_MAX_RESPONSE_BYTES: '9000000' },
      9_000_000,
    ],
  ])(
    'MCP_MAX_RESPONSE_BYTES 보다 작으면 경고를 남기고 큰 쪽을 쓴다: %s',
    (_name, env, limit) => {
      const booted = boot(env);
      expect(booted.limit).toBe(limit);
      expect(booted.warnings).toEqual([
        [expect.stringMatching(/MCP_MAX_READ_BYTES.*MCP_MAX_RESPONSE_BYTES/)],
      ]);
    },
  );

  it('숫자가 아니면 기본값을 쓴다', () => {
    expect(boot({ MCP_MAX_READ_BYTES: '5MB' }).limit).toBe(5_242_880);
  });
});
