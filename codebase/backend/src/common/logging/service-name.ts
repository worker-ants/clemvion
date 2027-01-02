// `instrumentation.ts` 가 가장 먼저 읽는 모듈이라 아무것도 import 하지 않는다.

/** 로그의 `service` 필드와 OpenTelemetry 의 서비스 이름. `OTEL_SERVICE_NAME` 이 비면 기본값을 쓴다. */
export function resolveServiceName(env: NodeJS.ProcessEnv): string {
  return env.OTEL_SERVICE_NAME || 'clemvion-backend';
}
