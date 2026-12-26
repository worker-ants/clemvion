/**
 * SOP 골든셋 응답 검사. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「판정」 5번과 응답 검사 규칙 표.
 *
 * 문장의 질은 보지 않고 코드로 가릴 수 있는 것만 본다. 기록(`--record`)과 실제 모델 평가에서만 실패로 센다. 재생은
 * 기록할 때 통과한 본문을 그대로 돌려주므로 다시 보지 않는다. agent-demo `eval/reply.ts`(커밋 2bf41b0)를 옮기고 코드
 * 값 목록만 clemvion 의 요청 건 상태 · 값 출처 · 처리 넘김 사유로 바꿨다.
 */
import type { CompiledProcedureBook } from '../book/procedure-book-compile';

export type SopReplyRule =
  | 'language'
  | 'corner-bracket'
  | 'dash'
  | 'code'
  | 'summary-key'
  | 'internal-id';

export interface SopReplyIssue {
  rule: SopReplyRule;
  /** 걸린 조각 */
  text: string;
}

export interface SopReplyCheckOptions {
  /** 더 볼 코드 값. 절차집의 영문 열거 값(`CARD` · `POINT`) 같은 것 */
  codes?: readonly string[];
  /** 영문이지만 괜찮은 말. 상품명 · 약어. 대소문자를 가리지 않는다 */
  allow?: readonly string[];
}

/** 한글 대 영문 글자의 비율이 이보다 낮으면 영어로 쓴 응답이다 */
const MIN_HANGUL_RATIO = 0.6;

/**
 * 고객에게 보이면 안 되는 코드 값. `-` · `_` 가 든 것만 본다. `done` · `api` 같은 낱말은 언어 검사가 잡는다.
 * 요청 건 상태 · 값 출처 · 처리 넘김 사유의 정본은 runner 타입(`SopCaseStatus` · `SopValueSource` · `SopHandoffReason`)이다.
 */
const JOINED_CODES = [
  'awaiting_choice',
  'awaiting_confirm',
  'awaiting_approval',
  'blocked_on_lock',
  'handed_off',
  'user-classified',
  'previous-output',
  'llm-composed',
  'customer_request',
  'approval_required',
  'validation_failed',
  'tool_failed',
];

/** 늘 괜찮은 영문. 주문번호 · 접수번호 · 쿠폰 코드는 따로 걷어 낸다 */
const ALWAYS_ALLOWED = [
  'A/S',
  'AS',
  'VIP',
  'USB',
  'SSD',
  'HDD',
  'OS',
  'PC',
  'LCD',
  'OLED',
  'HDMI',
  'Wi-Fi',
  'WiFi',
];

const escapeRegExp = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function sopReplyIssues(
  text: string,
  options: SopReplyCheckOptions = {},
): SopReplyIssue[] {
  const issues: SopReplyIssue[] = [];
  const push = (rule: SopReplyRule, piece: string): void => {
    if (!issues.some((i) => i.rule === rule && i.text === piece)) {
      issues.push({ rule, text: piece });
    }
  };

  for (const m of text.matchAll(/[「『][^」』]*[」』]?|[」』]/g)) {
    push('corner-bracket', m[0]);
  }
  // 값이 없음을 뜻하는 줄표 한 글자는 괜찮다. 글자 사이에서 문장을 잇는 줄표만 잡는다.
  for (const m of text.matchAll(/\S\s*—\s*\S/g)) push('dash', m[0]);

  for (const code of JOINED_CODES) {
    if (
      new RegExp(`(^|[^a-z_-])${escapeRegExp(code)}($|[^a-z_-])`).test(text)
    ) {
      push('code', code);
    }
  }
  for (const code of options.codes ?? []) {
    if (
      new RegExp(
        `(^|[^A-Za-z0-9_])${escapeRegExp(code)}($|[^A-Za-z0-9_])`,
      ).test(text)
    ) {
      push('code', code);
    }
  }

  // 응답 요약의 키: `이어받은_값` · `awaitingConfirmation` · `caseId`
  for (const m of text.matchAll(/[가-힣]+(?:_[가-힣]+)+/g))
    push('summary-key', m[0]);
  for (const m of text.matchAll(/\b[a-z]+[A-Z][A-Za-z]*\b/g))
    push('summary-key', m[0]);

  // 시스템 식별자: 고객 · 절차 · 개념 · 안내 문서 id
  for (const m of text.matchAll(/\b(?:cus|s|t|u|th)_[A-Za-z0-9]+\b/g)) {
    push('internal-id', m[0]);
  }
  for (const m of text.matchAll(
    /\b(?:model|sym|inq|kb|tool)\.[a-z0-9.]+[a-z0-9]\b/g,
  )) {
    push('internal-id', m[0]);
  }

  const latin =
    stripAllowed(text, [...ALWAYS_ALLOWED, ...(options.allow ?? [])]).match(
      /[A-Za-z]/g,
    )?.length ?? 0;
  const hangul = text.match(/[가-힣]/g)?.length ?? 0;
  if (latin + hangul > 0 && hangul / (latin + hangul) < MIN_HANGUL_RATIO) {
    push('language', text.slice(0, 40));
  }
  return issues;
}

function stripAllowed(text: string, allow: readonly string[]): string {
  let out = text.replace(/\b[A-Z]+\d+\b/g, ' ');
  for (const word of allow) {
    out = out.replace(new RegExp(escapeRegExp(word), 'gi'), ' ');
  }
  return out;
}

/** 절차집 필요 값 · 계약 입력의 영문 대문자 열거 값. 응답에 옮겨 적으면 안 되는 코드 값이다. */
export function sopBookEnumCodes(book: CompiledProcedureBook): string[] {
  const values = [
    ...book.procedures.flatMap((p) =>
      Object.values(p.needs).flatMap((need) =>
        need.type.kind === 'enum' ? (need.type.values ?? []) : [],
      ),
    ),
    ...book.tools.flatMap((tool) =>
      Object.values(tool.input).flatMap((field) =>
        field.kind === 'enum' ? (field.values ?? []) : [],
      ),
    ),
  ];
  return [...new Set(values.filter((v) => /^[A-Z_]+$/.test(v)))].sort();
}
