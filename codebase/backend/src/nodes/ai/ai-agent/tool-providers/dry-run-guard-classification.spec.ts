import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { stripComments } from '../../../../common/__test-utils__/source-scan';

/**
 * dry-run 재실행 가드의 분류 등록부. 근거: CLE-EXEC-RERUN-DRYRUN 「부수효과 판정」.
 *
 * `AgentToolProvider` 구현체마다 `ctx.dryRun` 을 각자 해석한다. 새 provider 가 이 규약을
 * 잊어도 컴파일과 provider 단위 테스트는 통과하고, 그러면 dry-run 재실행이 외부 MCP
 * `tools/call` 이나 쇼핑몰 쓰기를 그대로 보낸다. 그래서 provider 가 늘 때 분류를 정하게
 * 이 테스트가 막는다. 가드한 provider 는 소스에 `ctx.dryRun` 분기가, 짝 spec 에 `dryRun: true`
 * 케이스가 있어야 한다. 가드하지 않는 provider 는 면제 사유를 여기에 적는다.
 *
 * 이 파일은 `ctx.dryRun` 분기와 모의 응답 빌더가 있는지만 본다. 내부 MCP 브리지
 * (Cafe24 · MakeShop)는 그 분기를 공용 함수(`DRY_RUN_DELEGATED`)에 맡긴다. 어떤 벤더 판정 함수로
 * 모의 여부를 정하는지는 `integration/dry-run-state-changing-get.spec.ts` 「dry-run 판정 배선」 이
 * 통합 operation 실행 층에서 본다.
 */
const DRY_RUN_GUARDED = [
  'McpToolProvider',
  'Cafe24McpToolProvider',
  'MakeshopMcpToolProvider',
] as const;

/**
 * `ctx.dryRun` 분기를 공용 함수에 맡긴 provider. `call` 은 provider 소스가 부르는 함수, `file` 은 그 함수가 있는
 * 파일이다. 분기와 모의 응답 빌더는 `file` 에서 본다.
 */
const DRY_RUN_DELEGATED: Partial<
  Record<(typeof DRY_RUN_GUARDED)[number], { call: string; file: string }>
> = {
  Cafe24McpToolProvider: {
    call: 'runOperationToolCall',
    file: 'integration-operation-tool-call.ts',
  },
  MakeshopMcpToolProvider: {
    call: 'runOperationToolCall',
    file: 'integration-operation-tool-call.ts',
  },
};

const DRY_RUN_EXEMPT: Record<string, string> = {
  KbToolProvider:
    '지식 베이스 검색(읽기 전용). 외부 시스템에 쓰지 않고 워크스페이스 안 데이터만 읽는다.',
  RenderToolProvider:
    '프레젠테이션 노드 렌더링(UI 출력). 외부 시스템을 부르지 않는다.',
};

const PROVIDER_FILE = /-tool-provider\.ts$/;
const IMPLEMENTS_PROVIDER =
  /\bclass\s+(\w+)[^{]*\bimplements\b[^{]*\bAgentToolProvider\b/g;

function discoverProviders(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of readdirSync(__dirname).filter((f) =>
    PROVIDER_FILE.test(f),
  )) {
    const source = readFileSync(join(__dirname, file), 'utf8');
    for (const match of source.matchAll(IMPLEMENTS_PROVIDER)) {
      found.set(match[1], file);
    }
  }
  return found;
}

describe('AgentToolProvider dry-run 가드 분류', () => {
  const providers = discoverProviders();

  it('모든 provider 구현체가 가드 또는 면제로 분류돼 있다', () => {
    const classified = [
      ...DRY_RUN_GUARDED,
      ...Object.keys(DRY_RUN_EXEMPT),
    ].sort();

    // 새 provider 를 만들었다면: 외부 시스템을 부르거나 바꾸는 경우 ctx.dryRun 일 때
    // buildDryRunMockedToolResult 로 모의 응답을 돌려주고(짝 spec 에 케이스를 더한다) 위 DRY_RUN_GUARDED 에
    // 올린다. 읽기 전용이면 DRY_RUN_EXEMPT 에 사유와 함께 올린다.
    expect([...providers.keys()].sort()).toEqual(classified);
  });

  it('면제 사유가 비어 있지 않다', () => {
    for (const [name, reason] of Object.entries(DRY_RUN_EXEMPT)) {
      expect({ name, hasReason: reason.trim().length > 0 }).toEqual({
        name,
        hasReason: true,
      });
    }
  });

  it.each([...DRY_RUN_GUARDED])(
    '%s 는 ctx.dryRun 분기와 dry-run 단위 테스트를 둔다',
    (name) => {
      const file = providers.get(name);
      expect(file).toBeDefined();
      // 주석에만 남은 이름으로 통과하지 않게 주석을 걷어 내고 본다.
      const codeOf = (rel: string): string =>
        stripComments(readFileSync(join(__dirname, rel), 'utf8'));
      const delegated = DRY_RUN_DELEGATED[name];
      if (delegated) {
        expect(codeOf(file as string)).toMatch(
          new RegExp(`\\b${delegated.call}\\s*\\(`),
        );
      }
      const source = codeOf(delegated ? delegated.file : (file as string));
      const spec = readFileSync(
        join(__dirname, (file as string).replace(/\.ts$/, '.spec.ts')),
        'utf8',
      );

      expect(source).toMatch(/\bctx\.dryRun\b/);
      expect(source).toMatch(/\bbuildDryRunMockedToolResult\s*\(/);
      expect(spec).toMatch(/\bdryRun:\s*true\b/);
    },
  );
});
