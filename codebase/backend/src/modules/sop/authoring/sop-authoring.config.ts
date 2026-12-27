/** 작성 어시스턴트의 상한. 근거: NERV `CLE-SOP-AUTHOR` 「상한」 · 「작성 실행」, `CLE-SOP-AUTHOR-PROPOSAL` 「단계」. */

/** 서버 설정(환경 변수)으로 바꾸는 상한 */
export interface SopAuthoringLimits {
  /** 원문의 글자 수 */
  sourceChars: number;
  /** 제안 항목의 수 */
  items: number;
  /** 작성 실행 하나의 모델 호출 수. 다시 묻기 · 나눠 묻기 · 재시도도 센다. */
  llmCalls: number;
  /** 작성 실행의 시한(ms) */
  timeoutMs: number;
}

export const SOP_AUTHORING_DEFAULT_LIMITS: Readonly<SopAuthoringLimits> = {
  sourceChars: 30_000,
  items: 40,
  llmCalls: 60,
  timeoutMs: 10 * 60_000,
};

const LIMIT_ENV: Readonly<Record<keyof SopAuthoringLimits, string>> = {
  sourceChars: 'SOP_AUTHORING_MAX_SOURCE_CHARS',
  items: 'SOP_AUTHORING_MAX_ITEMS',
  llmCalls: 'SOP_AUTHORING_MAX_LLM_CALLS',
  timeoutMs: 'SOP_AUTHORING_TIMEOUT_MS',
};

type Env = Record<string, string | undefined>;

/** 1 이상의 정수만 받고 나머지(빈 값 포함)는 기본값을 쓴다. */
function readLimit(env: Env, limit: keyof SopAuthoringLimits): number {
  const value = Number(env[LIMIT_ENV[limit]]?.trim() || Number.NaN);
  return Number.isSafeInteger(value) && value >= 1
    ? value
    : SOP_AUTHORING_DEFAULT_LIMITS[limit];
}

/** 호출마다 읽어서 테스트가 값을 바꿀 수 있다. */
export function sopAuthoringLimits(env: Env = process.env): SopAuthoringLimits {
  return {
    sourceChars: readLimit(env, 'sourceChars'),
    items: readLimit(env, 'items'),
    llmCalls: readLimit(env, 'llmCalls'),
    timeoutMs: readLimit(env, 'timeoutMs'),
  };
}

export const SOP_AUTHORING_MAX_FILE_BYTES = 5 * 1024 * 1024;

export const SOP_AUTHORING_PDF_LIMITS = {
  pages: 50,
  /** 글로 바꾸는 시한(ms) */
  timeoutMs: 10_000,
  /** 워커 하나가 쓸 수 있는 메모리(MB) */
  memoryMb: 512,
  /** 서버마다 차례를 기다릴 수 있는 PDF 의 수 */
  waiting: 4,
} as const;

/** 원문을 Redis 에 두는 시간. `queued` 로 기다릴 수 있는 시간과 같다. */
export const SOP_AUTHORING_QUEUED_SECONDS = 30 * 60;

/** 진행 신호가 이만큼 멈춘 `running` 은 끊긴 것으로 본다. */
export const SOP_AUTHORING_STALE_SECONDS = 60;

/** 절차집마다 남기는 완료한 작성 실행의 수 */
export const SOP_AUTHORING_KEEP_COMPLETED = 5;

/** 작성 실행 하나가 함께 부르는 모델 호출의 수 */
export const SOP_AUTHORING_PARALLEL_CALLS = 3;

/** 모델 호출마다 보내는 출력 한도(토큰) */
export const SOP_AUTHORING_MAX_OUTPUT_TOKENS = 8_192;
