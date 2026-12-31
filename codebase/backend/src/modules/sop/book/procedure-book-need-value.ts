/**
 * 필요 값의 종류로 값을 읽는다. 승인 검증(읽을 수 없는 기본값)과 runner(스키마 계층)가 함께 쓴다.
 * 근거: NERV `CLE-SOP-TURN-VALID-CHECK` 「3계층 검증」 「수 표기」.
 */
import type { ProcedureBookNeed } from './procedure-book-definition.schema';

/** 맞지 않는 사유는 승인 검증의 문제 코드 이름에도 쓴다(`unreadable-default:<사유>`). */
export type SchemaCheck =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'empty' | 'type' | 'enum' };

/** 부호 · 십진 숫자(쉼표는 천 단위 자리만) · 소수부. */
export const NUMBER_TEXT = /^[+-]?(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/;

/**
 * 글을 수로 읽는다. 받는 표기가 아니면 undefined 다. `Number()` 만 쓰면 「1,5」 가 15, 「0x10」 이 16 이 되어 고객이 쓴 것과
 * 다른 수로 카드나 주문이 만들어진다. 받는 표기의 표는 `codebase/shared-fixtures/sop/number-text.json` 이고 웹채팅 ·
 * 편집기의 확인 카드도 같은 표로 시험한다.
 * 근거: NERV `CLE-SOP-TURN-VALID-CHECK` 「수 표기」.
 */
export function parseNumberText(text: string): number | undefined {
  const trimmed = text.trim();
  if (!NUMBER_TEXT.test(trimmed)) return undefined;
  // 자릿수가 아주 많으면 표기는 맞아도 Infinity 가 된다.
  const value = Number(trimmed.replace(/,/g, ''));
  return Number.isFinite(value) ? value : undefined;
}

/**
 * 스키마 계층. 필요 값 규격의 형식만 느슨하게 본다. 수는 십진 표기의 글도({@link parseNumberText}), 불리언은
 * 'true' · 'false' 도 받아 그 종류의 값으로 바꾼다. null · undefined 는 위반이 아니라 찾지 못한 것이라 이 함수에 넣지 않는다.
 */
export function checkNeedSchema(
  need: Pick<ProcedureBookNeed, 'type'>,
  value: unknown,
): SchemaCheck {
  const { kind, values } = need.type;
  switch (kind) {
    case 'string':
    case 'text':
      if (typeof value === 'string') {
        return value.trim() === ''
          ? { ok: false, reason: 'empty' }
          : { ok: true, value };
      }
      if (typeof value === 'number' && Number.isFinite(value)) {
        return { ok: true, value: String(value) };
      }
      return { ok: false, reason: 'type' };
    case 'number': {
      if (typeof value === 'number') {
        return Number.isFinite(value)
          ? { ok: true, value }
          : { ok: false, reason: 'type' };
      }
      if (typeof value === 'string') {
        const parsed = parseNumberText(value);
        if (parsed !== undefined) return { ok: true, value: parsed };
      }
      return { ok: false, reason: 'type' };
    }
    case 'boolean':
      if (typeof value === 'boolean') return { ok: true, value };
      if (value === 'true' || value === 'false') {
        return { ok: true, value: value === 'true' };
      }
      return { ok: false, reason: 'type' };
    case 'enum':
      return typeof value === 'string' && (values ?? []).includes(value)
        ? { ok: true, value }
        : { ok: false, reason: 'enum' };
    default:
      return { ok: true, value };
  }
}
