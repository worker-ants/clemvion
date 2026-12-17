/**
 * 실제 모델 자리에 두는 가짜 LLM. 기록 · 실제 모델 평가 테스트가 함께 쓴다. 실제 모델은 부르지 않는다.
 *
 * 응답 meta 의 지시문은 호출 키 계산과 같게 채운다(기록 LLM 이 둘을 대조한다). 개념은 발화의 낱말로 고르고
 * 절차는 첫 후보를 고른다. 값은 필드 이름별 정규식으로 찾는다.
 */
import { FakeLlm } from '../../runner/__tests__/sop-fakes';
import type {
  SopClassifyRequest,
  SopComposeRequest,
  SopLlmPort,
  SopLlmResponse,
  SopLlmScope,
} from '../../runner/sop-runner.ports';
import { sopCallKeyFor, type SopLlmOp } from '../sop-call-key';

export interface SopModelLikeOptions {
  /** 판단용 모델 이름. 응답 작성용은 `<이름>-compose` 다 */
  model?: string;
  /** 발화 낱말 → 개념 id. 앞에서부터 처음 맞는 것을 고른다 */
  concepts?: readonly (readonly [RegExp, string])[];
  /** 필드 이름 → 발화에서 값을 찾는 정규식. 숫자 필드는 `numberFields` 에 넣는다 */
  extractPatterns?: Record<string, RegExp>;
  /** 찾은 글자를 숫자로 바꿔 넘길 필드 */
  numberFields?: readonly string[];
  /** 응답 작성 글. 기본은 응답 검사를 통과하는 한국어 문장이다 */
  composeText?: (request: SopComposeRequest, scope: SopLlmScope) => string;
  /** 응답 meta 의 `durationMs` */
  durationMs?: number;
}

/** 골든셋 대본 `delivery-track` · `cancel-only-before-shipping` 이 쓰는 개념 */
const GOLDEN_CONCEPTS: readonly (readonly [RegExp, string])[] = [
  [/취소/, 'inq.cancel'],
  [/어디/, 'inq.delivery'],
];

export function sopModelLike(options: SopModelLikeOptions = {}): SopLlmPort {
  const model = options.model ?? 'test-model';
  const concepts = options.concepts ?? GOLDEN_CONCEPTS;
  const numberFields = new Set(options.numberFields ?? []);
  const fake = new FakeLlm();
  const choose = (request: SopClassifyRequest, id: string) =>
    request.candidates.some((c) => c.id === id) ? id : null;
  fake.classifyBy.concept = (request) => {
    const hit = concepts.find(([pattern]) => pattern.test(request.utterance));
    return { primary: hit ? choose(request, hit[1]) : null, others: [] };
  };
  fake.classifyBy.procedure = (request) => ({
    primary: request.candidates[0]?.id ?? null,
    others: [],
  });
  const patterns = options.extractPatterns ?? { 주문번호: /\b([A-Z]\d{4})\b/ };
  fake.extractBy = (request) => {
    const values: Record<
      string,
      { value: unknown; evidence: [number, number] | null }
    > = {};
    for (const field of request.fields) {
      const match = patterns[field.name]?.exec(request.utterance);
      if (!match) continue;
      const raw = match[1] ?? match[0];
      values[field.name] = {
        value: numberFields.has(field.name) ? Number(raw) : raw,
        evidence: [match.index, match.index + match[0].length],
      };
    }
    return { values };
  };
  let composeScope: SopLlmScope | null = null;
  // 기록 · 실제 모델 평가는 응답 검사를 켜므로 작성 글이 한국어여야 한다.
  fake.composeBy = (request) => ({
    text:
      options.composeText?.(request, composeScope!) ??
      '확인했습니다. 요청하신 내용을 바로 처리해 드릴게요.',
  });
  const wrap =
    <Op extends SopLlmOp>(op: Op) =>
    async (
      request: never,
      scope: SopLlmScope,
    ): Promise<SopLlmResponse<unknown>> => {
      composeScope = scope;
      const response = await (
        fake[op] as (
          r: never,
          s: SopLlmScope,
        ) => Promise<SopLlmResponse<unknown>>
      )(request, scope);
      const { prompt } = sopCallKeyFor(op, request);
      return {
        result: response.result,
        meta: {
          promptVersion: prompt.version,
          promptHash: prompt.hash,
          provider: 'test-provider',
          model: op === 'compose' ? `${model}-compose` : model,
          params: { temperature: 0 },
          durationMs: options.durationMs ?? 5,
          callIndex: 0,
        },
      };
    };
  return {
    classify: wrap('classify'),
    extract: wrap('extract'),
    judge: wrap('judge'),
    compose: wrap('compose'),
  } as SopLlmPort;
}
