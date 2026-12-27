/**
 * 값의 이름이 자격 증명을 뜻할 때 그 값을 가린다. 근거: NERV `CLE-SOP-EVAL-TRACE-STORE` 「이름으로 가리는 값」.
 *
 * 공용 마스킹(`deepRedactSecrets`)은 값이 바로 든 키의 이름을 본다. 추적 이벤트의 `{ field, value }` 처럼 이름이 떨어져
 * 있는 자리와 한글 이름은 알아보지 못해서 SOP 안에서 이 규칙을 먼저 건다. 공용 규칙은 다른 노드의 응답도 함께 쓰므로
 * 여기서 넓히지 않는다.
 */
import {
  isCredentialKeyName,
  isMaskedMarker,
  VALUE_MASK_MARKER,
} from '../../../shared/utils/sanitize-error-message';

/** 이름이 이 말로 끝나면 자격 증명이다. 견주기 전에 이름에서 기호와 빈칸을 빼고 소문자로 바꾼다. */
const CREDENTIAL_ENDINGS = [
  'password',
  'passwd',
  'pwd',
  'passcode',
  'passphrase',
  'secret',
  'token',
  'otp',
  'apikey',
  'privatekey',
  'secretkey',
  'accesskey',
  '비밀번호',
  '비밀번호확인',
  '비번',
  '암호',
  '패스워드',
  '토큰',
  '시크릿',
  '인증번호',
  '인증코드',
  '핀번호',
  'pin번호',
  'otp번호',
  '비밀키',
  '개인키',
  '인증키',
  '액세스키',
  'api키',
] as const;

const TRAILING_NOTE = /[([{][^()[\]{}]*[)\]}]\s*$/u;
const SYMBOLS = /[^\p{L}\p{N}]/gu;
/** 앞이 숫자가 아닌 자리에서만 읽기 시작한다. 이 조건이 없으면 숫자가 긴 이름에서 시간이 길이의 제곱으로 는다. */
const TRAILING_DIGITS = /(?<!\p{N})\p{N}+$/u;

const toWord = (text: string): string =>
  text.replace(SYMBOLS, '').replace(TRAILING_DIGITS, '').toLowerCase();

/** 필요 값이나 도구 입력의 이름이 자격 증명을 뜻하는가. 끝말만 본다. 「비밀번호 재설정 이메일」은 아니다. */
export function isSopCredentialName(name: string): boolean {
  if (isCredentialKeyName(name)) return true;
  const whole = name.normalize('NFKC');
  // 「(비밀번호)」처럼 이름 전체가 괄호 안이면 괄호만 벗긴다.
  const word = toWord(whole.replace(TRAILING_NOTE, '')) || toWord(whole);
  return CREDENTIAL_ENDINGS.some((ending) => word.endsWith(ending));
}

/** 이름이 자격 증명을 뜻하면 값을 통째로 가린다. 빈 값과 이미 가린 값은 그대로 둔다. */
export function redactSopNamedValue(name: string, value: unknown): unknown {
  if (value === null || value === undefined || value === '') return value;
  if (isMaskedMarker(value) || !isSopCredentialName(name)) return value;
  return VALUE_MASK_MARKER;
}

/** `{ 이름: 값 }` 의 값을 가린다. */
export function redactSopNamedValues(
  values: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      name,
      redactSopNamedValue(name, value),
    ]),
  );
}

/**
 * 이름이 자격 증명을 뜻하면 `{ value, source }` 의 `value` 를 가린다. 출처는 남긴다. 시나리오의 기대에는 출처만 적을 수
 * 있어 `{ source }` 는 그대로 둔다. 그 밖의 모양은 통째로 가린다.
 */
export function redactSopSourcedValue(name: string, entry: unknown): unknown {
  if (isRecord(entry)) {
    if ('value' in entry) {
      return { ...entry, value: redactSopNamedValue(name, entry.value) };
    }
    if (Object.keys(entry).every((key) => key === 'source')) return entry;
  }
  return redactSopNamedValue(name, entry);
}

/** `{ 이름: { value, source } }` 의 값마다 {@link redactSopSourcedValue} 를 건다. */
export function redactSopSourcedValues(
  values: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).map(([name, entry]) => [
      name,
      redactSopSourcedValue(name, entry),
    ]),
  );
}

/**
 * 추적 이벤트 `data` 에서 이름으로 가리는 자리를 가린 사본. 저장하기 전과 조회 응답에서 함께 쓴다. 조회하는 행은 크기
 * 상한으로 필드가 빠졌거나 이미 가려졌을 수 있어 모양이 다른 자리는 그대로 둔다.
 */
export function redactSopTraceNames(
  type: string,
  data: Record<string, unknown>,
): Record<string, unknown> {
  switch (type) {
    case 'acquire':
      return redactAcquire(data);
    case 'turn_start':
      return isRecord(data.input) && isRecord(data.input.changes)
        ? {
            ...data,
            input: {
              ...data.input,
              changes: redactSopNamedValues(data.input.changes),
            },
          }
        : data;
    case 'tool_call':
      return redactArgs(data);
    case 'handoff':
      return Array.isArray(data.heldActions)
        ? {
            ...data,
            heldActions: data.heldActions.map((held: unknown) =>
              isRecord(held) ? redactArgs(held) : held,
            ),
          }
        : data;
    default:
      return data;
  }
}

function redactAcquire(data: Record<string, unknown>): Record<string, unknown> {
  const { field, value, offered } = data;
  if (typeof field !== 'string') return data;
  return {
    ...data,
    ...('value' in data ? { value: redactSopNamedValue(field, value) } : {}),
    ...(Array.isArray(offered)
      ? {
          offered: offered.map((item: unknown) =>
            redactSopNamedValue(field, item),
          ),
        }
      : {}),
  };
}

const redactArgs = (data: Record<string, unknown>): Record<string, unknown> =>
  isRecord(data.args)
    ? { ...data, args: redactSopSourcedValues(data.args) }
    : data;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
