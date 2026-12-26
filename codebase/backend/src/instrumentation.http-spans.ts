/**
 * HTTP 스팬에서 URL 의 경로 · 쿼리와 클라이언트 IP 를 지운다. 규칙은 CLE-OBS-LOGGING-METRICS
 * 「HTTP 스팬에 남기는 값」.
 *
 * `main.ts` 가 가장 먼저 읽는 `instrumentation.ts` 에서 쓴다. 계측할 모듈(`http` 등)을 여기서
 * import 하면 계측보다 먼저 로드되므로 `@opentelemetry/api` 말고는 타입만 가져온다.
 */
import { SpanKind, type Attributes } from '@opentelemetry/api';
import type { NodeSDKConfiguration } from '@opentelemetry/sdk-node';

type SpanExporter = NodeSDKConfiguration['traceExporter'];
type FinishedSpan = Parameters<SpanExporter['export']>[0][number];

/** `https://user:pw@host:8443/a?b` → `https://host:8443`. 호스트가 없거나 읽지 못하면 undefined. */
function originOf(url: unknown): string | undefined {
  if (typeof url !== 'string' || !URL.canParse(url)) return undefined;
  const { protocol, host } = new URL(url);
  return host ? `${protocol}//${host}` : undefined;
}

/**
 * 스팬 속성에서 남겨도 되는 것만 골라 새 객체로 돌려준다.
 *
 * 가릴 쿼리 이름을 목록으로 두지 않는다. Telegram 봇 토큰은 경로에 있고, 워크플로우의 HTTP 노드는
 * 사용자가 정한 주소를 부르므로 이름을 미리 알 수 없다.
 * @internal — export 는 단위 테스트 전용.
 */
export function redactUrlAttributes(
  attributes: Attributes,
  kind: SpanKind,
): Attributes {
  const kept: Attributes = {};
  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'url.full') {
      const origin = originOf(value);
      if (origin) kept[name] = origin;
      continue;
    }
    if (name.startsWith('url.') && name !== 'url.scheme') continue;
    if (name.startsWith('client.')) continue;
    // 받는 요청의 상대는 클라이언트(또는 프록시)다. 보내는 쪽 스팬의 같은 속성은 우리가 붙은 서버라 남긴다.
    if (kind === SpanKind.SERVER && name.startsWith('network.peer.')) continue;
    kept[name] = value;
  }
  return kept;
}

/**
 * `exporter` 로 나가는 모든 스팬의 속성에 {@link redactUrlAttributes} 를 적용한다. 계측마다 따로
 * 거르지 않으므로 나중에 더한 계측에도 적용된다. HTTP 메트릭은 내보내기 전에 계산되어 영향이 없다.
 */
export function withRedactedUrls(exporter: SpanExporter): SpanExporter {
  return {
    export: (spans, done) => exporter.export(spans.map(redactSpan), done),
    shutdown: () => exporter.shutdown(),
    forceFlush: () => exporter.forceFlush?.() ?? Promise.resolve(),
  };
}

/**
 * 원래 스팬은 다른 처리기도 볼 수 있어서 고치지 않고 속성만 바꾼 스팬을 만든다. 나머지 값과
 * `spanContext()` 같은 메서드는 프로토타입으로 이은 원래 스팬에서 읽는다(펼쳐서 복사하면 메서드가 빠진다).
 */
function redactSpan(span: FinishedSpan): FinishedSpan {
  return Object.create(span, {
    attributes: {
      value: redactUrlAttributes(span.attributes, span.kind),
      enumerable: true,
    },
  }) as FinishedSpan;
}
