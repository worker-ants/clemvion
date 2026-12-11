/**
 * 기록 재생 LLM. 골든셋 기록에서 호출 키로 응답을 찾아 돌려준다.
 * 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「재생 규칙」, `CLE-SOP-EVAL` REQ-SOPEVAL-017 · 018.
 *
 * - 판단 연산(분류 · 추출 · 판정)의 기록이 없으면 {@link SopReplayMissError} 를 던진다. 제공자 에러
 *   (`SopLlmProviderError`)가 아니므로 runner 가 턴을 에러로 끝내지 않고 그대로 던져 시나리오가 실패한다.
 * - 응답 작성 기록이 없으면 {@link SOP_REPLAY_PLACEHOLDER_TEXT} 를 돌려주고 `composeMisses` 에 남긴다.
 *   하네스가 이 목록을 보고 그 턴 응답에 `reply.placeholder` 를 단다.
 * - 같은 키를 기록보다 많이 부르면 마지막 기록을 되풀이한다.
 * - 돌려주는 meta 는 기록의 meta 에 `durationMs: 0` · `replayed: true` 를 얹은 것이다.
 */
import type {
  SopClassifyRequest,
  SopClassifyResult,
  SopComposeRequest,
  SopComposeResult,
  SopExtractRequest,
  SopExtractResult,
  SopJudgeRequest,
  SopJudgeResult,
  SopLlmCallMeta,
  SopLlmPort,
  SopLlmResponse,
  SopLlmScope,
} from '../runner/sop-runner.ports';
import {
  SOP_JUDGMENT_OPS,
  sopCallKeyFor,
  type SopLlmOp,
  type SopLlmRequestOf,
  type SopLlmResultOf,
} from './sop-call-key';
import type { SopGoldenCalls } from './sop-golden-recording';

/** 응답 작성 기록이 없을 때 돌려주는 글 */
export const SOP_REPLAY_PLACEHOLDER_TEXT = '(기록 없는 응답)';

/** 기록을 찾지 못한 호출 */
export interface SopReplayMiss {
  scenarioId: string;
  op: SopLlmOp;
  promptVersion: string;
  key: string;
}

/** 판단 연산의 기록이 없다. 다시 기록해야 한다. */
export class SopReplayMissError extends Error {
  readonly miss: SopReplayMiss;

  constructor(miss: SopReplayMiss) {
    super(
      `SOP 골든셋 기록 없음: 시나리오 ${miss.scenarioId} · 연산 ${miss.op} · 프롬프트 ${miss.promptVersion} · 키 ${miss.key}. ` +
        '프롬프트나 LLM 입력이 바뀌었으면 eval:sop --record 로 다시 기록한다.',
    );
    this.name = 'SopReplayMissError';
    this.miss = miss;
  }
}

type SopResultOf<Op extends SopLlmOp> = SopLlmResultOf<Op>;

/** 시나리오 하나를 재생하는 LLM 포트. 시나리오마다 새로 만든다. */
/** 응답 작성 기록이 없어 자리표시 글을 돌려준 횟수를 밝히는 LLM 포트의 선택 확장. 하네스가 구체 클래스 대신 이 모양을 본다. */
export interface SopReplayProbe {
  readonly composeMisses: readonly unknown[];
}

export function isSopReplayProbe(
  llm: SopLlmPort,
): llm is SopLlmPort & SopReplayProbe {
  return Array.isArray((llm as Partial<SopReplayProbe>).composeMisses);
}

export class ReplaySopLlm implements SopLlmPort, SopReplayProbe {
  /** 기록이 없어 던진 판단 연산 */
  readonly misses: SopReplayMiss[] = [];
  /** 기록이 없어 자리표시 글을 돌려준 응답 작성 연산 */
  readonly composeMisses: SopReplayMiss[] = [];
  private readonly used = new Map<string, number>();

  constructor(
    private readonly calls: SopGoldenCalls,
    readonly scenarioId: string,
  ) {}

  classify(
    request: SopClassifyRequest,
    _scope?: SopLlmScope,
  ): Promise<SopLlmResponse<SopClassifyResult>> {
    return this.respond('classify', request);
  }

  extract(
    request: SopExtractRequest,
    _scope?: SopLlmScope,
  ): Promise<SopLlmResponse<SopExtractResult>> {
    return this.respond('extract', request);
  }

  judge(
    request: SopJudgeRequest,
    _scope?: SopLlmScope,
  ): Promise<SopLlmResponse<SopJudgeResult>> {
    return this.respond('judge', request);
  }

  compose(
    request: SopComposeRequest,
    _scope?: SopLlmScope,
  ): Promise<SopLlmResponse<SopComposeResult>> {
    return this.respond('compose', request);
  }

  private respond<Op extends SopLlmOp>(
    op: Op,
    request: SopLlmRequestOf<Op>,
  ): Promise<SopLlmResponse<SopResultOf<Op>>> {
    try {
      return Promise.resolve(this.take(op, request));
    } catch (err) {
      return Promise.reject(err as Error);
    }
  }

  private take<Op extends SopLlmOp>(
    op: Op,
    request: SopLlmRequestOf<Op>,
  ): SopLlmResponse<SopResultOf<Op>> {
    const { key, prompt } = sopCallKeyFor(op, request);
    const records = Object.hasOwn(this.calls, this.scenarioId)
      ? this.calls[this.scenarioId][key]
      : undefined;
    if (!records || records.length === 0) {
      const miss: SopReplayMiss = {
        scenarioId: this.scenarioId,
        op,
        promptVersion: prompt.version,
        key,
      };
      if (SOP_JUDGMENT_OPS.includes(op)) {
        this.misses.push(miss);
        throw new SopReplayMissError(miss);
      }
      this.composeMisses.push(miss);
      return {
        result: { text: SOP_REPLAY_PLACEHOLDER_TEXT },
        meta: {
          promptVersion: prompt.version,
          promptHash: prompt.hash,
          durationMs: 0,
          replayed: true,
        },
      };
    }
    const count = this.used.get(key) ?? 0;
    this.used.set(key, count + 1);
    const record = records[Math.min(count, records.length - 1)];
    if (record.op !== op) {
      throw new Error(
        `SOP 골든셋 기록이 어긋났다: 키 ${key} 는 ${op} 호출인데 기록은 ${record.op} 이다`,
      );
    }
    const meta: SopLlmCallMeta = {
      ...structuredClone(record.meta),
      durationMs: 0,
      replayed: true,
    };
    return {
      result: structuredClone(record.result),
      meta,
    };
  }
}
