import { Logger } from '@nestjs/common';
import {
  aiAgentNodeComponent,
  buildAiAgentToolProviders,
} from './ai-agent.component';
import { AiAgentHandler } from './ai-agent.handler';
import { Cafe24McpToolProvider } from './tool-providers/cafe24-mcp-tool-provider';
import { KbToolProvider } from './tool-providers/kb-tool-provider';
import { MakeshopMcpToolProvider } from './tool-providers/makeshop-mcp-tool-provider';
import { McpToolProvider } from './tool-providers/mcp-tool-provider';
import { RenderToolProvider } from './tool-providers/render-tool-provider';
import type { HandlerDependencies } from '../../core/node-component.interface';

function depsWith(extra: Partial<HandlerDependencies>): HandlerDependencies {
  return {
    integrationsService: {},
    mcpClientService: {},
    ...extra,
  } as unknown as HandlerDependencies;
}

/** 등록된 provider 의 클래스를 등록 순서대로. */
function providerClasses(extra: Partial<HandlerDependencies>): unknown[] {
  return buildAiAgentToolProviders(depsWith(extra)).map((p) => p.constructor);
}

describe('buildAiAgentToolProviders — provider 등록', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => warn.mockRestore());

  const ops = {} as HandlerDependencies['integrationOps'];
  const cafe24 = {} as HandlerDependencies['cafe24ApiClient'];
  const makeshop = {} as HandlerDependencies['makeshopApiClient'];

  it.each([
    [
      'Cafe24 · MakeShop 모두',
      { cafe24ApiClient: cafe24, makeshopApiClient: makeshop },
      [Cafe24McpToolProvider, MakeshopMcpToolProvider],
    ],
    ['Cafe24 만', { cafe24ApiClient: cafe24 }, [Cafe24McpToolProvider]],
    ['MakeShop 만', { makeshopApiClient: makeshop }, [MakeshopMcpToolProvider]],
    ['ApiClient 없음', {}, []],
  ] as const)(
    '실행 층이 있고 ApiClient 가 %s 있으면 그 벤더 브리지만 McpToolProvider 앞에 등록하고 경고하지 않는다',
    (_label, clients, bridges) => {
      expect(providerClasses({ ...clients, integrationOps: ops })).toEqual([
        KbToolProvider,
        ...bridges,
        McpToolProvider,
        RenderToolProvider,
      ]);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'Cafe24 · MakeShop 모두',
      { cafe24ApiClient: cafe24, makeshopApiClient: makeshop },
    ],
    ['Cafe24 만', { cafe24ApiClient: cafe24 }],
    ['MakeShop 만', { makeshopApiClient: makeshop }],
  ] as const)(
    '실행 층이 없고 ApiClient 가 %s 있으면 브리지를 등록하지 않고 한 번 경고한다',
    (_label, clients) => {
      expect(providerClasses(clients)).toEqual([
        KbToolProvider,
        McpToolProvider,
        RenderToolProvider,
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
    },
  );

  it('실행 층도 ApiClient 도 없으면 브리지 없이 경고하지 않는다', () => {
    expect(providerClasses({})).toEqual([
      KbToolProvider,
      McpToolProvider,
      RenderToolProvider,
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('createHandler 는 같은 조립으로 핸들러를 만든다(실행 층 없이 ApiClient 만 주면 경고한다)', () => {
    const handler = aiAgentNodeComponent.createHandler(
      depsWith({ cafe24ApiClient: cafe24 }),
    );
    expect(handler).toBeInstanceOf(AiAgentHandler);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
