/**
 * 보강함이 추적 이벤트의 저장된 `data` 에서 읽는 필드. 이름을 추적의 `data` 타입에서 가져와 형식이 바뀌면 컴파일 때 드러난다.
 * 값은 저장된 JSON 이므로 타입을 믿지 않고 읽는 쪽이 검사한다. 근거: NERV `CLE-SOP-INBOX` 「이벤트에서 읽는 값」.
 */
import type { SopTraceDataMap, SopTraceTurnInput } from '../trace';

type FieldOf<T> = T extends unknown ? keyof T & string : never;

/** 저장된 `data`. `truncated` 는 저장할 때 줄이거나 지운 자리의 목록이다. */
export type SopInboxStoredData<K extends keyof SopTraceDataMap> = {
  [F in FieldOf<SopTraceDataMap[K]> | 'truncated']?: unknown;
};

/** 저장된 `turn_start.input` */
export type SopInboxStoredInput = {
  [F in FieldOf<SopTraceTurnInput>]?: unknown;
};

/** SQL 에 적을 필드 이름. 작은따옴표를 붙여 돌려준다. */
export function traceField<K extends keyof SopTraceDataMap>(
  _type: K,
  field: FieldOf<SopTraceDataMap[K]>,
): string {
  return `'${field}'`;
}
