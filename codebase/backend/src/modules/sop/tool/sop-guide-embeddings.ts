import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import type { ProcedureBookEmbeddingMap } from '../procedure-books/entities/procedure-book-version.entity';
import { ProcedureBookVersion } from '../procedure-books/entities/procedure-book-version.entity';

/** 승인 버전 하나의 안내 문서 임베딩과 그것을 계산한 설정. */
export interface SopGuideEmbeddingSet {
  configId: string;
  model: string;
  /** 안내 문서 ID → 벡터. 승인 때 저장한 값 그대로다. */
  vectors: ProcedureBookEmbeddingMap;
}

/** 캐시에 둘 버전 수. 넘치면 가장 오래 쓰지 않은 것부터 버린다. */
export const SOP_GUIDE_EMBEDDINGS_CACHE_SIZE = 32;

/**
 * 캐시에 두는 벡터 값(숫자)의 총개수 상한. 숫자 하나가 8바이트라 약 32MB 다. 한 버전의 안내 문서 수는 정의 본문
 * 한도로만 묶여 항목 수 상한만으로는 메모리가 작게 묶이지 않는다. 합이 넘치면 가장 오래 쓰지 않은 버전부터 버리고,
 * 혼자 넘는 버전은 캐시에 넣지 않는다.
 */
export const SOP_GUIDE_EMBEDDINGS_CACHE_MAX_VECTOR_VALUES = 4_000_000;

interface CacheEntry {
  set: SopGuideEmbeddingSet;
  vectorValues: number;
}

/**
 * 승인 버전의 안내 문서 임베딩 읽기. 근거: NERV `CLE-SOP-TOOL-SERVICE` 「안내 문서 임베딩」, `CLE-SOP-BOOK` 「임베딩 저장」.
 *
 * 승인 버전 행은 고치지 않으므로 버전 ID 로 캐시한다. 워크스페이스는 확인하지 않는다. 부르는 쪽이 같은 버전 ID 로
 * 계약을 찾을 때(`SopToolContracts.find`) 이미 확인했다.
 */
@Injectable()
export class SopGuideEmbeddings {
  /** 버전 ID → 임베딩. `Map` 의 삽입 순서를 최근 사용 순서로 쓴다. */
  private readonly cache = new Map<string, CacheEntry>();
  private cachedVectorValues = 0;

  constructor(
    @InjectRepository(ProcedureBookVersion)
    private readonly versions: Repository<ProcedureBookVersion>,
  ) {}

  /** 버전의 안내 문서 임베딩. 버전 행이 없으면 `null`. 읽기 실패는 던진다. */
  async find(bookVersionId: string): Promise<SopGuideEmbeddingSet | null> {
    const cached = this.cache.get(bookVersionId);
    if (cached) {
      this.cache.delete(bookVersionId);
      this.cache.set(bookVersionId, cached);
      return cached.set;
    }
    const row = await this.versions.findOne({
      where: { id: bookVersionId },
      select: {
        id: true,
        embeddingConfigId: true,
        embeddingModel: true,
        guideEmbeddings: true,
      },
    });
    if (!row) return null;
    const set: SopGuideEmbeddingSet = {
      configId: row.embeddingConfigId,
      model: row.embeddingModel,
      vectors: row.guideEmbeddings,
    };
    this.remember(bookVersionId, set);
    return set;
  }

  private remember(bookVersionId: string, set: SopGuideEmbeddingSet): void {
    // 같은 버전을 동시에 읽으면 둘 다 여기로 온다. 앞에 넣은 것을 빼고 다시 넣어 개수를 두 번 세지 않는다.
    this.forget(bookVersionId);
    // 쓸 수 있는 벡터를 가려 두어 검색이 호출마다 값을 다시 훑지 않게 한다.
    usableGuideVectors(set.vectors);
    const vectorValues = countVectorValues(set.vectors);
    if (vectorValues > SOP_GUIDE_EMBEDDINGS_CACHE_MAX_VECTOR_VALUES) return;
    this.cache.set(bookVersionId, { set, vectorValues });
    this.cachedVectorValues += vectorValues;
    // 앞쪽 키가 가장 오래 쓰지 않은 버전이다. 순회 중 지운 키는 다시 나오지 않는다.
    for (const key of this.cache.keys()) {
      if (
        this.cache.size <= SOP_GUIDE_EMBEDDINGS_CACHE_SIZE &&
        this.cachedVectorValues <= SOP_GUIDE_EMBEDDINGS_CACHE_MAX_VECTOR_VALUES
      ) {
        break;
      }
      this.forget(key);
    }
  }

  private forget(bookVersionId: string): void {
    const entry = this.cache.get(bookVersionId);
    if (!entry) return;
    this.cache.delete(bookVersionId);
    this.cachedVectorValues -= entry.vectorValues;
  }
}

const usableVectorsCache = new WeakMap<object, ReadonlyMap<string, number[]>>();

/**
 * 안내 문서 ID → 쓸 수 있는 벡터. 비었거나 유한하지 않은 값이 있는 벡터는 뺀다. 같은 `vectors` 객체에는 한 번만
 * 계산한다. 승인 버전의 벡터는 바뀌지 않는다.
 */
export function usableGuideVectors(
  vectors: ProcedureBookEmbeddingMap,
): ReadonlyMap<string, number[]> {
  if (vectors === null || typeof vectors !== 'object') return new Map();
  const memo = usableVectorsCache.get(vectors);
  if (memo) return memo;
  const usable = new Map<string, number[]>();
  for (const [id, vector] of Object.entries(vectors) as [string, unknown][]) {
    if (
      Array.isArray(vector) &&
      vector.length > 0 &&
      vector.every((item) => typeof item === 'number' && Number.isFinite(item))
    ) {
      usable.set(id, vector as number[]);
    }
  }
  usableVectorsCache.set(vectors, usable);
  return usable;
}

/** 저장된 값이 배열이 아니어도 세다가 멈추지 않는다. 쓸 수 있는지는 검색이 따로 본다. */
function countVectorValues(vectors: ProcedureBookEmbeddingMap): number {
  if (vectors === null || typeof vectors !== 'object') return 0;
  let count = 0;
  for (const vector of Object.values(vectors)) {
    if (Array.isArray(vector)) count += vector.length;
  }
  return count;
}
