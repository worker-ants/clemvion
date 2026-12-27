/**
 * 저장 전 추적 `data` 정리. 자격 증명을 가리고 행 크기 상한을 건다.
 * 근거: NERV `CLE-SOP-EVAL-TRACE-STORE` 「행 크기 상한」 「줄인 자리 표시」, Task `CLE-T-684HF0` 경계
 * 「이벤트에 비밀 값 · 자격 증명을 싣지 않는다」.
 *
 * 스펙은 발행 · 조회 때 자격 증명 마스킹을 건다. 저장 전에도 같은 함수(`deepRedactSecrets`)로 가려 DB 에 비밀 값이
 * 남지 않게 한다. 같은 마스킹을 두 번 걸어도 결과가 같아서 발행 · 조회에서 보이는 값은 달라지지 않는다.
 * 값과 떨어진 자리에 있는 이름으로 가리는 일은 여기서 하지 않는다. 부르는 쪽이 먼저 한다(`sop-credential-name.ts`).
 */
import { deepRedactSecrets } from '../../../shared/utils/sanitize-error-message';
import {
  SOP_TRACE_ARRAY_LIMIT,
  SOP_TRACE_DATA_BYTE_LIMIT,
  SOP_TRACE_STRING_LIMIT,
} from './sop-trace-event.types';

/** 줄인 자리를 적는 키. 크기 상한으로 지우지 않는다. */
const TRUNCATED_KEY = 'truncated';

/**
 * 「행 크기 상한」을 건 새 `data` 를 돌려준다. 입력은 바꾸지 않는다. 입력의 `truncated` 키는 버린다.
 *
 * 순서는 스펙 표 그대로다.
 * 1. 자격 증명을 가린다. 먼저 자르면 비밀 값이 경계에서 잘려 가림 패턴에 걸리지 않을 수 있다.
 * 2~3. 문자열은 2,000자(코드 포인트), 배열은 50개까지 남긴다. 깊이와 상관없이 모든 자리에 건다.
 * 4. UTF-8 JSON 크기가 16 KiB 를 넘으면 최상위 필드를 큰 것부터 지운다.
 *
 * 줄인 자리는 `truncated` 에 경로(`input.text`, `calls[0].operation`, `items`)로 적는다. 줄인 자리가 없으면 싣지 않는다.
 */
export function sanitizeSopTraceData(
  data: Record<string, unknown>,
): Record<string, unknown> {
  // `truncated` 는 이 함수가 줄인 자리만 담는다. 입력에 같은 이름의 키가 있으면 먼저 버린다(크기 셈과 반환 값이 어긋나지 않게).
  const { [TRUNCATED_KEY]: _ignored, ...input } = data;
  void _ignored;
  const redacted = deepRedactSecrets(input);
  const truncated: string[] = [];
  const out = limitValues(redacted, '', truncated);
  const record =
    out !== null && typeof out === 'object' && !Array.isArray(out)
      ? (out as Record<string, unknown>)
      : {};
  const fitted = fitDataSize(record, truncated);
  return truncated.length > 0
    ? { ...fitted, [TRUNCATED_KEY]: truncated }
    : fitted;
}

/**
 * 저장된 `data` 에서 `field` 가 크기 상한(표의 4)으로 지워진 최상위 필드인지. `truncated` 에 이름이 있고 키가 없을 때만
 * 참이다. 근거: NERV `CLE-SOP-EVAL-TRACE-STORE` 「지운 필드 읽기」, REQ-SOPEVAL-030.
 *
 * 문자열 · 배열의 뒷부분만 잘린 필드는 이름이 적혀 있어도 키가 남아 있으므로 거짓이다. `truncated` 에 이름이 없는 빈
 * 필드도 거짓이다. 처음부터 값이 없던 필드이기 때문이다.
 */
export function isSopTraceFieldDropped(
  data: Record<string, unknown>,
  field: string,
): boolean {
  const truncated = data[TRUNCATED_KEY];
  return (
    Array.isArray(truncated) &&
    truncated.includes(field) &&
    !Object.hasOwn(data, field)
  );
}

/**
 * 문자열과 배열의 상한(표의 2 · 3)을 건다.
 *
 * 배열은 앞 50개를 먼저 남기고 남은 항목 안으로 내려간다. 남은 항목 안의 문자열은 문자열 상한대로 자른다. 잘라 낸
 * 항목 안의 자리는 저장 값에 없으므로 `truncated` 에 적지 않는다.
 */
function limitValues(
  value: unknown,
  path: string,
  truncated: string[],
): unknown {
  if (typeof value === 'string') {
    const cut = cutCodePoints(value, SOP_TRACE_STRING_LIMIT);
    if (cut !== null) truncated.push(path);
    return cut ?? value;
  }
  if (Array.isArray(value)) {
    let items: unknown[] = value;
    if (items.length > SOP_TRACE_ARRAY_LIMIT) {
      items = items.slice(0, SOP_TRACE_ARRAY_LIMIT);
      truncated.push(path);
    }
    return items.map((item, index) =>
      limitValues(item, `${path}[${index}]`, truncated),
    );
  }
  if (value === null || typeof value !== 'object') return value;
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = limitValues(item, path ? `${path}.${key}` : key, truncated);
  }
  return out;
}

/**
 * `data` 전체 크기 상한(표의 4)을 건다. `truncated` 를 넣어 직렬화한 크기가 16 KiB 를 넘으면 직렬화 크기가 가장 큰
 * 최상위 필드부터 지운다. 크기가 같으면 키 이름 순서로 먼저 오는 필드를 지운다. 지운 키는 `truncated` 에 더한다.
 *
 * 앞에서 자른 최상위 필드를 지우면 경로가 이미 적혀 있어 다시 적지 않는다(한 자리는 한 번만). 지울 필드가 남지 않으면
 * 상한을 넘어도 멈춘다. `truncated` 자신은 지우지 않기 때문이다.
 */
function fitDataSize(
  record: Record<string, unknown>,
  truncated: string[],
): Record<string, unknown> {
  if (sizeWith(record, truncated) <= SOP_TRACE_DATA_BYTE_LIMIT) return record;

  // 필드를 지워도 다른 필드의 크기는 바뀌지 않으므로 지울 순서를 한 번만 정한다.
  const order = Object.keys(record)
    .filter((key) => key !== TRUNCATED_KEY)
    .map((key) => ({ key, bytes: jsonBytes(record[key]) }))
    .sort((a, b) =>
      a.bytes !== b.bytes ? b.bytes - a.bytes : compareKeys(a.key, b.key),
    );

  const kept: Record<string, unknown> = { ...record };
  for (const { key } of order) {
    if (sizeWith(kept, truncated) <= SOP_TRACE_DATA_BYTE_LIMIT) break;
    delete kept[key];
    if (!truncated.includes(key)) truncated.push(key);
  }
  return kept;
}

/** `truncated` 를 넣어 직렬화한 `data` 의 크기. 줄인 자리가 없으면 `truncated` 키를 싣지 않으므로 세지 않는다. */
function sizeWith(
  record: Record<string, unknown>,
  truncated: readonly string[],
): number {
  return jsonBytes(
    truncated.length > 0 ? { ...record, [TRUNCATED_KEY]: truncated } : record,
  );
}

/** UTF-8 JSON 직렬화 크기. 직렬화되지 않는 값(`undefined` 등)은 싣지 않으므로 0 이다. */
function jsonBytes(value: unknown): number {
  const json = JSON.stringify(value) as string | undefined;
  return json === undefined ? 0 : Buffer.byteLength(json, 'utf8');
}

/**
 * 일반 객체인지. 일반 객체만 내려가고 Date 같은 객체는 JSON 직렬화에 맡긴다.
 * 프로토타입이 `Object.prototype` 과 같은지 견주지 않고 프로토타입의 프로토타입이 없는지 본다. 다른 realm 에서 만든
 * 객체(예: jest 테스트 환경의 `structuredClone` 사본)도 일반 객체로 보려는 것이다.
 */
function isPlainObject(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/** 키 이름 순서. 로케일에 따라 달라지지 않게 UTF-16 코드 단위로 비교한다. */
function compareKeys(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** 코드 포인트가 `limit` 개를 넘으면 앞 `limit` 개를 돌려준다. 넘지 않으면 null. 서로게이트 쌍을 가르지 않는다. */
function cutCodePoints(value: string, limit: number): string | null {
  // UTF-16 길이가 한도 이하면 코드 포인트 수도 한도 이하다.
  if (value.length <= limit) return null;
  let count = 0;
  let end = 0;
  for (const codePoint of value) {
    if (count === limit) return value.slice(0, end);
    count += 1;
    end += codePoint.length;
  }
  return null;
}
