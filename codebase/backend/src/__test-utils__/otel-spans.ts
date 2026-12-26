/**
 * `OTEL_ENABLED=true` 로 읽은 `instrumentation.ts` 의 설정을 실제 계측에 붙이는 테스트 도우미.
 *
 * NodeSDK 와 Prometheus 서버, 트레이스를 보내는 OTLP exporter 만 가짜다. 계측은 실제 패키지이고
 * 스팬은 메모리에 모은다.
 */
import type { NodeSDKConfiguration } from '@opentelemetry/sdk-node';

type Instrumentations = NodeSDKConfiguration['instrumentations'];
export type Instrumentation = Exclude<Instrumentations[number], unknown[]>;
type SpanExporter = NodeSDKConfiguration['traceExporter'];
export type FinishedSpan = Parameters<SpanExporter['export']>[0][number];

/** 계측이 `require` 훅에 등록하는 patch 정의. jest 는 그 훅을 거치지 않아 직접 부른다. */
export interface ModuleDefinition {
  name: string;
  files: PatchPoint[];
  patch(moduleExports: unknown, version?: string): unknown;
  unpatch(moduleExports: unknown, version?: string): void;
}
type PatchPoint = Pick<ModuleDefinition, 'name' | 'patch' | 'unpatch'>;

export interface ConfiguredOtel {
  instrumentations: Instrumentation[];
  traceExporter: SpanExporter;
  /** 트레이스 저장소로 나갔을 스팬. */
  exported: FinishedSpan[];
}

/**
 * @param enabled 켤 계측 이름(쉼표로 구분). undici 처럼 프로세스 전역 채널을 구독하는 계측이 같은
 *   jest worker 의 다른 테스트에 남지 않게 필요한 것만 켠다.
 */
export function loadConfiguredOtel(enabled: string): ConfiguredOtel {
  const captured: Partial<NodeSDKConfiguration>[] = [];
  const exported: FinishedSpan[] = [];
  const originalEnv = process.env;
  process.env = {
    ...originalEnv,
    OTEL_ENABLED: 'true',
    OTEL_NODE_ENABLED_INSTRUMENTATIONS: enabled,
  };
  const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  const once = jest.spyOn(process, 'once').mockReturnValue(process);
  jest.doMock('@opentelemetry/sdk-node', () => ({
    NodeSDK: class {
      constructor(config: Partial<NodeSDKConfiguration>) {
        captured.push(config);
      }
      start() {}
    },
  }));
  jest.doMock('@opentelemetry/exporter-prometheus', () => ({
    PrometheusExporter: class {},
  }));
  jest.doMock('@opentelemetry/exporter-trace-otlp-http', () => ({
    OTLPTraceExporter: class implements SpanExporter {
      export(
        spans: FinishedSpan[],
        done: Parameters<SpanExporter['export']>[1],
      ) {
        exported.push(...spans);
        done({ code: 0 });
      }
      shutdown = () => Promise.resolve();
    },
  }));
  try {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../instrumentation');
    });
  } finally {
    jest.dontMock('@opentelemetry/sdk-node');
    jest.dontMock('@opentelemetry/exporter-prometheus');
    jest.dontMock('@opentelemetry/exporter-trace-otlp-http');
    process.env = originalEnv;
    once.mockRestore();
    log.mockRestore();
  }
  expect(captured).toHaveLength(1);
  const [{ instrumentations = [], traceExporter }] = captured;
  if (!traceExporter) throw new Error('traceExporter 를 넘기지 않았다');
  return {
    instrumentations: instrumentations.flat(),
    traceExporter,
    exported,
  };
}

/** 설정에서 꺼낸 계측과 exporter 로 실제 NodeSDK 를 켠다. 스팬은 끝나는 즉시 내보낸다. */
export function startOtel({
  instrumentations,
  traceExporter,
}: ConfiguredOtel): { shutdown(): Promise<void> } {
  const { NodeSDK } = jest.requireActual<
    typeof import('@opentelemetry/sdk-node')
  >('@opentelemetry/sdk-node');
  const sdk = new NodeSDK({
    autoDetectResources: false,
    spanProcessors: [
      {
        onStart: () => undefined,
        onEnd: (span) => traceExporter.export([span], () => undefined),
        forceFlush: () => Promise.resolve(),
        shutdown: () => Promise.resolve(),
      },
    ],
    metricReaders: [],
    logRecordProcessors: [],
    instrumentations,
  });
  sdk.start();
  return {
    // undici 계측은 프로세스 전역 채널을 구독한다. 끄지 않으면 같은 worker 의 다른 테스트에 남는다.
    async shutdown() {
      instrumentations.forEach((item) => item.disable());
      await sdk.shutdown();
    },
  };
}

/** 이름이 `name` 인 계측의 patch 정의. */
export function moduleDefinitionsOf(
  instrumentations: Instrumentation[],
  name: string,
): ModuleDefinition[] {
  const found = instrumentations.find(
    (item) => item.instrumentationName === name,
  ) as unknown as { getModuleDefinitions(): ModuleDefinition[] } | undefined;
  if (!found) throw new Error(`켜지지 않은 계측: ${name}`);
  return found.getModuleDefinitions();
}

/** 이름 · 속성 · 상태 · 이벤트를 모두 이어 붙인 글. 어느 자리에 남아도 잡는다. */
export function dumpSpans(spans: FinishedSpan[]): string {
  return JSON.stringify(
    spans.map(({ name, attributes, status, events, links }) => ({
      name,
      attributes,
      status,
      events,
      links,
    })),
  );
}
