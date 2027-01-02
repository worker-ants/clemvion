import { ConsoleLogger, type LogLevel } from '@nestjs/common';

import { maskLogText } from './mask-log-text';
import { LogMaskBudget, maskLogEntry, maskLogValue } from './mask-log-value';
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
  /** JSON 한 줄을 만드는 동안 쓴다. 직렬화는 동기라서 줄끼리 섞이지 않는다. */
  private budget = new LogMaskBudget();

  constructor(options: { format: LogFormat; service: string }) {
    super({ json: options.format === 'json' });
    this.service = options.service;
    // 객체를 찍은 글자에는 색을 넣지 않는다. 문자열 메시지는 가린 뒤에 색을 입힌다({@link stringifyMessage}).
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
    const {
      level: _level,
      timestamp: _timestamp,
      message: resolved,
      ...rest
    } = base;
    const requestId = currentRequestId();
    // 한도는 적은 순서대로 쓴다. 로그 문장은 큰 추가 인자에 밀리지 않게 먼저 두고, 객체 메시지는 아주 클 수
    // 있어서 다른 필드를 밀어내지 않게 마지막에 둔다.
    const text = typeof resolved === 'string' ? { message: resolved } : {};
    const object = typeof resolved === 'string' ? {} : { message: resolved };
    return {
      timestamp: new Date().toISOString(),
      level: levelName(options.logLevel),
      service: this.service,
      ...(requestId ? { requestId } : {}),
      ...text,
      ...rest,
      ...object,
    } as unknown as ReturnType<ConsoleLogger['getJsonLogObject']>;
  }

  /** JSON 의 모든 값이 여기를 지난다. 직렬화하기 전에 가리므로 JSON 이 깨지지 않는다. */
  protected override stringifyReplacer(key: string, value: unknown): unknown {
    // 상위 클래스는 Map · Set · Error 를 `inspect` 한 문자열로 바꾼다. 바꾸기 전에 안쪽을 가린다.
    const replaced = super.stringifyReplacer(
      key,
      value instanceof Map || value instanceof Set || value instanceof Error
        ? maskLogValue(value, this.budget)
        : value,
    );
    return maskLogEntry(key, replaced, this.budget);
  }

  /** 직렬화에 실패하면 상위 클래스가 `inspect` 결과를 돌려준다. 그때는 가린 사본으로 다시 만든다. */
  protected override stringifyJsonLogObject(
    logObject: Record<string, unknown>,
  ): string {
    this.budget = new LogMaskBudget();
    const line = super.stringifyJsonLogObject(logObject);
    if (line.startsWith('{"')) return line;
    // 실패한 시도가 한도를 이미 썼으므로 새로 시작한다.
    this.budget = new LogMaskBudget();
    return maskLogText(
      super.stringifyJsonLogObject(
        maskLogValue(logObject) as Record<string, unknown>,
      ),
    );
  }

  /**
   * 텍스트 형식. 문자열은 가린 뒤에 색을 입히고, 그 밖의 값은 가린 사본을 `inspect` 한다.
   */
  protected override stringifyMessage(
    message: unknown,
    logLevel: LogLevel,
  ): string {
    const resolved: unknown = this.resolveMessage(message);
    if (typeof resolved === 'string') {
      return super.stringifyMessage(maskLogText(resolved), logLevel);
    }
    return maskLogText(
      super.stringifyMessage(maskLogValue(resolved), logLevel),
    );
  }

  protected override stringifyParams(params: Record<string, any>): string {
    return maskLogText(
      super.stringifyParams(maskLogValue(params) as Record<string, any>),
    );
  }

  protected override printStackTrace(stack: string): void {
    super.printStackTrace(stack ? maskLogText(stack) : stack);
  }
}
