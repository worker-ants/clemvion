import { Logger } from '@nestjs/common';
import { aiAgentNodeComponent } from './ai-agent.component';
import { Cafe24McpToolProvider } from './tool-providers/cafe24-mcp-tool-provider';
import { MakeshopMcpToolProvider } from './tool-providers/makeshop-mcp-tool-provider';
import { McpToolProvider } from './tool-providers/mcp-tool-provider';
import type { HandlerDependencies } from '../../core/node-component.interface';

function build(extra: Partial<HandlerDependencies>): unknown[] {
  const deps = {
    integrationsService: {},
    mcpClientService: {},
    ...extra,
  } as unknown as HandlerDependencies;
  const handler = aiAgentNodeComponent.createHandler(deps);
  const h = handler as unknown as Record<string, unknown>;
  const list = Object.values(h).find(
    (v) => Array.isArray(v) && v.some((p) => p instanceof McpToolProvider),
  );
  return list as unknown[];
}

describe('aiAgentNodeComponent.createHandler provider 등록', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => warn.mockRestore());

  const ops = {} as HandlerDependencies['integrationOps'];
  const cafe24 = {} as HandlerDependencies['cafe24ApiClient'];
  const makeshop = {} as HandlerDependencies['makeshopApiClient'];

  it('ApiClient 와 실행 층이 모두 있으면 브리지가 McpToolProvider 앞에 등록된다', () => {
    const providers = build({
      cafe24ApiClient: cafe24,
      makeshopApiClient: makeshop,
      integrationOps: ops,
    });
    const idx = (c: new (...a: never[]) => unknown) =>
      providers.findIndex((p) => p instanceof c);
    expect(idx(Cafe24McpToolProvider)).toBeGreaterThanOrEqual(0);
    expect(idx(MakeshopMcpToolProvider)).toBeGreaterThanOrEqual(0);
    expect(idx(Cafe24McpToolProvider)).toBeLessThan(idx(McpToolProvider));
    expect(idx(MakeshopMcpToolProvider)).toBeLessThan(idx(McpToolProvider));
    expect(warn).not.toHaveBeenCalled();
  });

  it('실행 층이 없으면 브리지를 등록하지 않고 경고한다', () => {
    const providers = build({
      cafe24ApiClient: cafe24,
      makeshopApiClient: makeshop,
    });
    expect(
      providers.some(
        (p) =>
          p instanceof Cafe24McpToolProvider ||
          p instanceof MakeshopMcpToolProvider,
      ),
    ).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('ApiClient 가 없으면 브리지를 등록하지 않는다', () => {
    const providers = build({ integrationOps: ops });
    expect(providers.some((p) => p instanceof Cafe24McpToolProvider)).toBe(
      false,
    );
    expect(providers.some((p) => p instanceof MakeshopMcpToolProvider)).toBe(
      false,
    );
  });
});
