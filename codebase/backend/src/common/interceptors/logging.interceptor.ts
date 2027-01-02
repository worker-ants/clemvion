import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { VALUE_MASK_MARKER } from '../../shared/utils/sanitize-error-message';
import { isHttpContext } from '../utils/http-context';

/**
 * Health probe 경로 ([로깅과 헬스 체크 「헬스 체크」](CLE-OBS-LOGGING#헬스-체크)).
 * readiness(`/api/health`)·liveness(`/api/health/live`)는 k8s probe 가 고빈도로
 * 호출하므로 성공 로그를 기본 억제한다 (아래 게이팅 규칙).
 */
const HEALTH_PROBE_PATHS = new Set(['/api/health', '/api/health/live']);

/** 값이 비밀인 경로 변수. 웹훅 경로는 [비밀 키 역할](CLE-TRIG-WEBHOOK-API#비밀성)을 한다. */
const SECRET_PATH_PARAM = /token|^endpointPath$/i;

/** 로그에 남길 경로. 쿼리는 빼고 값이 비밀인 경로 변수는 가린다. */
export function loggablePath(
  path: string,
  params: Record<string, unknown> | undefined,
): string {
  const secrets = Object.entries(params ?? {})
    .filter(([name]) => SECRET_PATH_PARAM.test(name))
    .map(([, value]) => value);
  if (secrets.length === 0) return path;
  return path
    .split('/')
    .map((segment) =>
      secrets.includes(decodePathSegment(segment))
        ? VALUE_MASK_MARKER
        : segment,
    )
    .join('/');
}

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * HTTP 요청·응답을 로깅하는 인터셉터 ([로깅과 헬스 체크 「로그 게이팅」](CLE-OBS-LOGGING#로그-게이팅)).
 *
 * health probe 경로(`/api/health`, `/api/health/live`)는 k8s 가 고빈도로 호출하므로
 * 성공 로그를 기본 억제한다 (게이팅 규칙):
 *   - 실패(status >= 400): `HEALTH_CHECK_LOG` 설정에 무관하게 항상 WARN 레벨 로그.
 *   - 성공(status < 400): `HEALTH_CHECK_LOG=true` 일 때만 INFO 레벨 로그.
 *
 * 그 외 경로는 결과와 무관하게 항상 INFO 레벨로 로그한다. 쿼리 문자열은 남기지 않는다.
 *
 * HTTP 요청만 로그한다. 전역 인터셉터는 WebSocket 게이트웨이 핸들러에도 붙는데(근거는
 * `isHttpContext`), 그 컨텍스트의 요청은 소켓이라 `url` 이 없다.
 */
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');
  /** HEALTH_CHECK_LOG=true 일 때만 health probe 성공 로그를 남긴다 (기본 false). */
  private readonly healthCheckLog: boolean;

  constructor(config: ConfigService) {
    // 대소문자/공백 무관 — 'true'/'True'/'TRUE'/' true ' 모두 허용.
    this.healthCheckLog =
      config.get<string>('HEALTH_CHECK_LOG')?.trim().toLowerCase() === 'true';
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (!isHttpContext(context)) {
      return next.handle();
    }
    const { method, url, params } = context.switchToHttp().getRequest<{
      method: string;
      url: string;
      params?: Record<string, unknown>;
    }>();
    const path = url.split('?')[0];
    const isHealthProbe = HEALTH_PROBE_PATHS.has(path);
    const now = Date.now();

    return next.handle().pipe(
      tap(() => {
        const response = context
          .switchToHttp()
          .getResponse<{ statusCode: number }>();
        const { statusCode } = response;
        const message = `${method} ${loggablePath(path, params)} ${statusCode} ${Date.now() - now}ms`;

        // Health probe 경로: 실패(>=400)는 항상 WARN, 성공은 HEALTH_CHECK_LOG 일 때만 INFO.
        if (isHealthProbe) {
          if (statusCode >= 400) {
            this.logger.warn(message);
          } else if (this.healthCheckLog) {
            this.logger.log(message);
          }
          return;
        }

        this.logger.log(message);
      }),
    );
  }
}
