/**
 * SOP 평가 하네스가 골든셋 · 템플릿 두 세계에서 함께 쓰는 중립 모듈. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「재생 규칙」 ·
 * 「픽스처 역할」.
 *
 * 세계 계약(`SopEvalWorld` 등) · 대본 `failures` 차례 · 도구 호출 기록 · 픽스처 안내 문서 검색 · principal 표 읽기를
 * 둔다. 골든셋 모듈(`sop-golden-tools` · `sop-golden-world`)과 템플릿 모듈(`sop-template-tools` · `sop-template-world`)은
 * 서로를 부르지 않고 이 모듈만 함께 쓴다.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { guideEmbeddingText } from '../book/procedure-book-approval-inputs';
import type { CompiledProcedureBook } from '../book/procedure-book-compile';
import {
  searchesKnowledgeBase,
  type ProcedureBookTool,
} from '../book/procedure-book-definition.schema';
import {
  canSeeGuide,
  rankGuides,
  readGuideSearchInput,
  truncateQuery,
} from '../tool/sop-guide-search';
import { sopToolFailure } from '../tool/sop-tool-codes';
import type { SopToolCall, SopToolFailure } from '../tool/sop-tool.types';
import type { SopToolPort } from '../runner/sop-runner.ports';

/** 대본 `failures` 한 줄. 그 도구의 다음 호출 `times` 번을 실패시킨다. */
export interface SopEvalInjectedFailure {
  tool: string;
  kind: 'transient' | 'business';
  message: string;
  times: number;
}

/** 대본 `failures` 를 도구마다 쌓아 두는 차례. 골든셋 · 템플릿 픽스처 도구가 함께 쓴다. */
export class SopInjectedFailureQueue {
  private readonly queues = new Map<string, SopEvalInjectedFailure[]>();

  /** 같은 도구에 여러 번 넣으면 넣은 순서대로 쓴다. */
  inject(failure: SopEvalInjectedFailure): void {
    const queue = this.queues.get(failure.tool) ?? [];
    for (let i = 0; i < failure.times; i++) queue.push(failure);
    this.queues.set(failure.tool, queue);
  }

  /** 그 도구의 다음 실패. 없으면 `null` 이다. 주입 종류는 「변환 규칙」대로 실행기 실패 코드로 바꾼다. */
  next(toolId: string): SopToolFailure | null {
    const injected = this.queues.get(toolId)?.shift();
    if (!injected) return null;
    return sopToolFailure(
      injected.kind === 'transient'
        ? 'SOP_TOOL_UNAVAILABLE'
        : 'SOP_TOOL_REJECTED',
    );
  }
}

/**
 * 픽스처 안내 문서 검색. 운영 승인 경로의 문서 글(`guideEmbeddingText`)을 결정적 가짜 임베딩으로 견준다.
 * 안내 문서 `acl.roles` 는 principal 의 픽스처 역할로 본다. 지식 저장소에서 찾는 계약은 픽스처에 저장소가 없어 저장소를
 * 고르지 않은 노드와 같은 실패로 끝낸다.
 */
export function searchFixtureGuides(
  tool: ProcedureBookTool,
  args: SopToolCall['args'],
  book: CompiledProcedureBook,
  roles: readonly string[],
):
  | { ok: true; output: Record<string, unknown>; replayed: boolean }
  | SopToolFailure {
  const input = readGuideSearchInput(args);
  if (input === null) return sopToolFailure('SOP_TOOL_INVALID_INPUT');
  if (searchesKnowledgeBase(tool)) {
    return sopToolFailure('SOP_TOOL_SEARCH_NOT_CONFIGURED');
  }
  const candidates = book.guides
    .map((guide, order) => ({
      guide,
      order,
      vector: sopEvalFakeEmbedding(guideEmbeddingText(guide)),
    }))
    .filter((candidate) => canSeeGuide(candidate.guide, roles));
  const rows = rankGuides(
    candidates,
    sopEvalFakeEmbedding(truncateQuery(input.query)),
    input.topK,
  );
  return { ok: true, output: { rows }, replayed: false };
}

/** 도구 호출 기록. 판정에는 쓰지 않고 테스트와 리포트가 읽는다. */
export interface SopEvalToolCallLog {
  contractId: string;
  input: Record<string, unknown>;
  ok: boolean;
  code?: string;
}

/** 결정적 가짜 임베딩. agent-demo `FakeEmbedding`(64차원, 문자 unigram · bigram 해시)과 같은 벡터를 낸다. */
export function sopEvalFakeEmbedding(text: string, dimensions = 64): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const s = text.toLowerCase().replace(/\s+/g, ' ');
  for (let i = 0; i < s.length; i++) {
    const uni = s.slice(i, i + 1);
    const bi = s.slice(i, i + 2);
    vector[fnv1a(uni) % dimensions] += 0.5;
    if (bi.length === 2) vector[fnv1a(bi) % dimensions] += 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0)) || 1;
  return vector.map((x) => x / norm);
}

function fnv1a(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const principalsFileSchema = z.object({
  principals: z.record(
    z.string(),
    z.object({
      userId: z.string(),
      verified: z.boolean(),
      method: z.string(),
      source: z.null(),
      roles: z.array(z.string()).min(1),
    }),
  ),
});

/** 대본 고객 이름 하나의 identity 와 픽스처 역할 */
export interface SopEvalPrincipal {
  /** 트리거 identity. 역할은 싣지 않는다 */
  identity: Record<string, unknown>;
  /** 픽스처 도구가 실행기 자리에서 돌려주는 역할(CLE-SOP-EVAL-GOLDEN 「픽스처 역할」) */
  roles: readonly string[];
}

/** 하네스가 시나리오마다 새로 만드는 픽스처 도구. 실행기 자리에서 대본 `failures` 도 받는다 */
export interface SopEvalTools extends SopToolPort {
  inject(failure: SopEvalInjectedFailure): void;
}

export interface SopEvalToolsOptions {
  /** 「오늘」. 픽스처 날짜 오프셋을 이 시각으로 편다 */
  now: Date;
  /** 승인 버전 id → 절차집. 모르는 버전이면 `null` */
  bookOf: (versionId: string) => CompiledProcedureBook | null;
  /** 시나리오 principal 의 픽스처 역할 */
  roles: readonly string[];
}

/**
 * 하네스가 시나리오를 돌리는 픽스처 세계. 골든셋 세계와 템플릿 세계(`sop-template-world.ts`)가 이 모양이다.
 * 하네스는 세계마다 다른 것(절차집 · 오늘 · 픽스처 도구)을 여기서 받는다.
 */
export interface SopEvalWorld {
  /** 대본 고객 이름 → identity · 픽스처 역할 */
  principals: Record<string, SopEvalPrincipal>;
  book: CompiledProcedureBook;
  /** 하네스의 「오늘」. 날짜 조건과 픽스처 날짜가 이 시각을 기준으로 한다 */
  now: Date;
  /** 시나리오 하나의 픽스처 도구. 행을 제자리에서 바꾸므로 시나리오마다 새로 만든다 */
  createTools(options: SopEvalToolsOptions): SopEvalTools;
}

/**
 * 대본 고객 이름 → identity · 픽스처 역할 표(`principals.yaml`)를 읽는다.
 *
 * @param dir 픽스처 디렉터리(`fixtures/principals.yaml` 이 있는 곳). 세계마다 자기 기본 경로를 넘긴다
 * @param source identity 의 회원 ID 출처(`source`)를 이 값으로 바꾼다. 템플릿 세계가 픽스처 쇼핑몰을 넣는다.
 *   주지 않으면 파일 값(`null`) 그대로다
 */
export function loadSopEvalPrincipals(
  dir: string,
  source?: { service: 'cafe24'; mallId: string },
): Record<string, SopEvalPrincipal> {
  const principals = principalsFileSchema.parse(
    parse(readFileSync(join(dir, 'fixtures/principals.yaml'), 'utf8')),
  ).principals;
  return Object.fromEntries(
    Object.entries(principals).map(([name, { roles, ...identity }]) => [
      name,
      {
        identity: source === undefined ? identity : { ...identity, source },
        roles,
      },
    ]),
  );
}
