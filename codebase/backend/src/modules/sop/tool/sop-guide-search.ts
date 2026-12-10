import { Injectable, Logger } from '@nestjs/common';
import { isDeadlineSignal } from '../../../nodes/integration/_ops/op-deadline';
import type { ProcedureBookGuide } from '../book';
import type { ProcedureBookEmbeddingMap } from '../procedure-books/entities/procedure-book-version.entity';
import { cosine } from '../runner/sop-candidates';
import { sopToolFailure, type SopToolCode } from './sop-tool-codes';
import { errorMessage } from '../../../common/utils/error-message';
import {
  SopGuideEmbeddings,
  type SopGuideEmbeddingSet,
} from './sop-guide-embeddings';
import { effectivePrincipal, principalRoles } from './sop-tool-owner';
import { SopQueryEmbedder } from './sop-query-embedder';
import type { SopToolArg, SopToolCall, SopToolFailure } from './sop-tool.types';

/**
 * 안내 문서 검색(`returns: guides` 계약). 근거: NERV `CLE-SOP-TOOL-SERVICE` 「안내 문서 검색」,
 * REQ-SOPTOOL-042 · 043(`CLE-SOP-TOOL`).
 *
 * 실행 층을 부르지 않고 호출 기록 · 활동 로그를 남기지 않는다. 결과의 공통 필드(`effect` · `owner` · `calls`)는
 * 실행기가 붙인다.
 */

/** 검색어를 임베딩할 때 쓰는 최대 글자 수(코드 포인트). 넘는 부분은 버리고 실패로 보지 않는다. */
export const SOP_GUIDE_QUERY_MAX_CHARS = 1_000;
export const SOP_GUIDE_TOP_K_DEFAULT = 3;
export const SOP_GUIDE_TOP_K_MAX = 10;

/** 결과 `rows` 의 한 줄. */
export interface SopGuideRow {
  docId: string;
  title: string;
  body: string;
  score: number;
}

export type SopGuideSearchResult =
  { ok: true; rows: SopGuideRow[] } | { ok: false; failure: SopToolFailure };

export interface SopGuideSearchInput {
  query: string;
  topK: number;
}

/** 안내 문서와 정의 순서 · 저장된 벡터. */
export interface SopGuideCandidate {
  guide: ProcedureBookGuide;
  order: number;
  vector: readonly number[];
}

/**
 * 입력 `query` · `topK` 를 읽는다. `query` 가 빈 문자열이거나 문자열이 아니면, `topK` 가 1~10 정수가 아니면 `null` 이다.
 * `topK` 가 없거나 `null` 이면 기본값이다. 출처 태그는 보지 않는다. 검색은 참조 필드를 쓰지 않는다.
 */
export function readGuideSearchInput(
  args: Record<string, SopToolArg>,
): SopGuideSearchInput | null {
  const query = Object.hasOwn(args, 'query') ? args.query.value : undefined;
  if (typeof query !== 'string' || query.length === 0) return null;
  const topK = Object.hasOwn(args, 'topK') ? args.topK.value : undefined;
  if (topK === undefined || topK === null) {
    return { query, topK: SOP_GUIDE_TOP_K_DEFAULT };
  }
  if (
    typeof topK !== 'number' ||
    !Number.isInteger(topK) ||
    topK < 1 ||
    topK > SOP_GUIDE_TOP_K_MAX
  ) {
    return null;
  }
  return { query, topK };
}

/** 앞 `max` 코드 포인트만 남긴다. 서로게이트 쌍을 가르지 않는다. */
export function truncateQuery(
  query: string,
  max = SOP_GUIDE_QUERY_MAX_CHARS,
): string {
  // UTF-16 길이가 max 이하면 코드 포인트 수도 max 이하다.
  if (query.length <= max) return query;
  let count = 0;
  let end = 0;
  for (const char of query) {
    if (count === max) break;
    end += char.length;
    count += 1;
  }
  return query.slice(0, end);
}

/** `acl.roles` 가 없으면 누구나, 있으면 역할이 하나라도 겹쳐야 본다. */
export function canSeeGuide(
  guide: ProcedureBookGuide,
  roles: readonly string[],
): boolean {
  const required = guide.acl.roles;
  return required.length === 0 || required.some((role) => roles.includes(role));
}

const usableVectorsMemo = new WeakMap<
  object,
  ReadonlyMap<string, readonly number[]>
>();

/**
 * 안내 문서 ID → 쓸 수 있는 벡터. 비었거나 숫자가 아니거나 유한하지 않은 값이 있는 벡터는 뺀다.
 *
 * 같은 `vectors` 객체에는 한 번만 계산하고 결과를 그 객체에 묶어 기억한다. 승인 버전의 임베딩은 읽은 뒤 고치지
 * 않는다는 가정이다(`SopGuideEmbeddings` 가 캐시한 객체를 그대로 돌려준다). 객체를 고쳐 쓰면 기억한 결과가 낡는다.
 */
export function usableGuideVectors(
  vectors: Readonly<ProcedureBookEmbeddingMap>,
): ReadonlyMap<string, readonly number[]> {
  if (vectors === null || typeof vectors !== 'object') return new Map();
  const memo = usableVectorsMemo.get(vectors);
  if (memo) return memo;
  const usable = new Map<string, readonly number[]>();
  for (const [id, vector] of Object.entries(vectors) as [string, unknown][]) {
    if (isUsableVector(vector)) usable.set(id, vector);
  }
  usableVectorsMemo.set(vectors, usable);
  return usable;
}

function isUsableVector(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'number' && Number.isFinite(item))
  );
}

/**
 * 안내 문서마다 저장된 벡터를 붙인다. 문서 하나라도 벡터가 없거나, 비었거나, 유한하지 않은 값이 있거나,
 * 차원이 다른 벡터가 섞였으면 `null` 이다. 승인 버전의 임베딩을 쓸 수 없다는 뜻이다.
 */
export function guideCandidates(
  guides: readonly ProcedureBookGuide[],
  vectors: ProcedureBookEmbeddingMap,
): SopGuideCandidate[] | null {
  if (vectors === null || typeof vectors !== 'object') return null;
  // 값 검증은 벡터 객체마다 한 번만 한다. 여기서는 문서 수만큼만 훑는다.
  const usable = usableGuideVectors(vectors);
  const candidates: SopGuideCandidate[] = [];
  let dimension: number | null = null;
  for (const [order, guide] of guides.entries()) {
    const vector = usable.get(guide.id);
    if (vector === undefined) return null;
    if (dimension !== null && vector.length !== dimension) return null;
    dimension = vector.length;
    candidates.push({ guide, order, vector });
  }
  return candidates;
}

/** 코사인 유사도가 높은 순으로 `topK` 개. 점수가 같으면 정의 순서다. 점수 하한은 없다. */
export function rankGuides(
  candidates: readonly SopGuideCandidate[],
  queryVector: readonly number[],
  topK: number,
): SopGuideRow[] {
  return candidates
    .map((candidate) => {
      const score = cosine(queryVector, candidate.vector);
      // 아주 큰 값끼리 곱해 넘치면 NaN 이 된다. 정렬이 깨지지 않게 0 으로 둔다.
      return { candidate, score: Number.isFinite(score) ? score : 0 };
    })
    .sort((a, b) => b.score - a.score || a.candidate.order - b.candidate.order)
    .slice(0, topK)
    .map(({ candidate, score }) => ({
      docId: candidate.guide.id,
      title: candidate.guide.title,
      body: candidate.guide.body,
      score,
    }));
}

function failed(code: SopToolCode): SopGuideSearchResult {
  return { ok: false, failure: sopToolFailure(code) };
}

/**
 * 안내 문서 검색. 순서는 입력 검사 → 저장된 문서 임베딩 읽기 → 검색어 임베딩 → 볼 수 있는 문서 고르기 → 순위다.
 *
 * - 검색어 임베딩은 볼 수 있는 문서가 없어도 만든다. 설정을 쓸 수 없을 때 역할과 상관없이 같은 결과가 나오게 한다.
 * - 검색어 임베딩의 차원이 저장된 문서 벡터와 다르면 그 설정을 이 버전에 쓸 수 없다고 보고
 *   `auth`(`SOP_TOOL_SEARCH_NOT_CONFIGURED`)를 돌려준다.
 * - 신호가 시한으로 끊기면 `SOP_TOOL_TIMEOUT` 이고, 시한이 아닌 이유로 끊기면 중단 이유를 던진다.
 */
@Injectable()
export class SopGuideSearch {
  private readonly logger = new Logger(SopGuideSearch.name);

  constructor(
    private readonly embeddings: SopGuideEmbeddings,
    private readonly embedder: SopQueryEmbedder,
  ) {}

  async search(
    call: SopToolCall,
    guides: readonly ProcedureBookGuide[],
  ): Promise<SopGuideSearchResult> {
    const input = readGuideSearchInput(call.args);
    if (input === null) return failed('SOP_TOOL_INVALID_INPUT');

    let stored: SopGuideEmbeddingSet | null;
    try {
      stored = await this.embeddings.find(call.bookVersionId);
    } catch (err) {
      this.logger.error(`guide embeddings read failed: ${errorMessage(err)}`);
      return failed('SOP_TOOL_UNAVAILABLE');
    }
    const candidates =
      stored === null ? null : guideCandidates(guides, stored.vectors);
    if (stored === null || candidates === null) {
      this.logger.warn(
        `guide embeddings unusable: version=${call.bookVersionId}`,
      );
      return failed('SOP_TOOL_SEARCH_NOT_CONFIGURED');
    }

    const embedded = await this.embedder.embed({
      text: truncateQuery(input.query),
      workspaceId: call.workspaceId,
      configId: stored.configId,
      model: stored.model,
      signal: call.signal,
    });
    if (call.signal.aborted) {
      if (isDeadlineSignal(call.signal)) return failed('SOP_TOOL_TIMEOUT');
      throw call.signal.reason;
    }
    if (!embedded.ok) {
      return failed(
        embedded.reason === 'mismatch'
          ? 'SOP_TOOL_SEARCH_NOT_CONFIGURED'
          : 'SOP_TOOL_SEARCH_UNAVAILABLE',
      );
    }
    const dimension = candidates[0]?.vector.length;
    if (dimension !== undefined && embedded.vector.length !== dimension) {
      this.logger.warn(
        `guide search dimension mismatch: version=${call.bookVersionId} stored=${dimension} query=${embedded.vector.length}`,
      );
      return failed('SOP_TOOL_SEARCH_NOT_CONFIGURED');
    }

    const roles = principalRoles(effectivePrincipal(call.principal));
    const visible = candidates.filter((candidate) =>
      canSeeGuide(candidate.guide, roles),
    );
    return { ok: true, rows: rankGuides(visible, embedded.vector, input.topK) };
  }
}
