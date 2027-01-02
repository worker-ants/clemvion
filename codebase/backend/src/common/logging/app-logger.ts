import { ConsoleLogger, type LogLevel } from '@nestjs/common';

import {
  isCredentialKeyName,
  VALUE_MASK_MARKER,
} from '../../shared/utils/sanitize-error-message';
import { maskLogText } from './mask-log-text';
import { currentRequestId } from './request-context';

// 근거: [로깅과 헬스 체크 「로그 형식」](CLE-OBS-LOGGING#로그-형식)

export type LogFormat = 'json' | 'text';

/**
 * `LOG_FORMAT`(`json` · `text`)을 따른다. 비었거나 모르는 값이면 운영은 `json`, 그 밖은 `text` 다.
 */
export function resolveLogFormat(env: NodeJS.ProcessEnv): LogFormat {
  const configured = env.LOG_FORMAT?.trim().toLowerCase();
  if (configured === 'json' || configured === 'text') return configured;
  return env.NODE_ENV === 'production' ? 'json' : 'text';
}

/** Nest 의 레벨 이름을 스펙의 표기로 바꾼다. 나머지는 대문자로만 바꾼다. */
function levelName(level: LogLevel): string {
  return level === 'log' ? 'INFO' : level.toUpperCase();
}

/**
 * 서버의 로거. Nest `ConsoleLogger` 의 출력에 두 가지를 더한다.
 *
 * - JSON 한 줄의 필드를 스펙에 맞추고 처리 중인 요청의 `requestId` 를 싣는다.
 * - 두 형식 모두 자격 증명과 이메일을 가린다. 시크릿 저장소에서 푼 평문은 모양을 알 수 없어 가리지 못하므로
 *   부른 모듈이 지운다([시크릿 저장소 「규칙」](CLE-INT-SECRET#규칙) 14).
 */
export class AppLogger extends ConsoleLogger {
  private readonly service: string;

  constructor(options: { format: LogFormat; service: string }) {
    super({ json: options.format === 'json' });
    this.service = options.service;
    // 값 사이에 색 코드가 끼면 마스킹 패턴이 자격 증명을 알아보지 못한다. 메시지와 레벨의 색은 그대로다.
    this.inspectOptions = { ...this.inspectOptions, colors: false };
  }

  protected override getJsonLogObject(
    message: unknown,
    options: Parameters<ConsoleLogger['getJsonLogObject']>[1],
  ): ReturnType<ConsoleLogger['getJsonLogObject']> {
    const base = super.getJsonLogObject(message, options) as Record<
      string,
      unknown
    >;
    const { level: _level, timestamp: _timestamp, ...rest } = base;
    const requestId = currentRequestId();
    return {
      timestamp: new Date().toISOString(),
      level: levelName(options.logLevel),
      service: this.service,
      ...(requestId ? { requestId } : {}),
      ...rest,
    } as unknown as ReturnType<ConsoleLogger['getJsonLogObject']>;
  }

  /** JSON 의 모든 값이 여기를 지난다. 직렬화하기 전에 가리므로 JSON 이 깨지지 않는다. */
  protected override stringifyReplacer(key: string, value: unknown): unknown {
    const replaced = super.stringifyReplacer(key, value);
    if (
      isCredentialKeyName(key) &&
      (typeof replaced === 'string' ||
        (typeof replaced === 'object' && replaced !== null))
    ) {
      return VALUE_MASK_MARKER;
    }
    return typeof replaced === 'string' ? maskLogText(replaced) : replaced;
  }

  /** 직렬화에 실패하면 상위 클래스가 `inspect` 결과를 돌려준다. 그 문자열은 위 함수를 지나지 않았다. */
  protected override stringifyJsonLogObject(
    logObject: Record<string, unknown>,
  ): string {
    const line = super.stringifyJsonLogObject(logObject);
    return line.startsWith('{"') ? line : maskLogText(line);
  }

  protected override stringifyMessage(
    message: unknown,
    logLevel: LogLevel,
  ): string {
    return maskLogText(super.stringifyMessage(message, logLevel));
  }

  protected override stringifyParams(params: Record<string, any>): string {
    return maskLogText(super.stringifyParams(params));
  }

  protected override printStackTrace(stack: string): void {
    super.printStackTrace(stack ? maskLogText(stack) : stack);
  }
}
