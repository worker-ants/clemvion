/**
 * 보강함 항목의 임베딩을 DB 에서 견준다. 근거: NERV `CLE-SOP-INBOX` 「묶음」 · 「임베딩」.
 *
 * 벡터 컬럼에는 차원이 없어서 길이가 다른 벡터가 섞일 수 있다. pgvector 의 거리 연산은 길이가 다르면 에러를 낸다.
 * WHERE 조건은 계산 순서가 정해져 있지 않아 길이 비교를 CASE 안에 둔다. 길이가 다른 쌍은 유사도가 NULL 이라 빠진다.
 * 모든 값이 0 인 벡터의 거리는 NaN 이고 PostgreSQL 은 NaN 을 모든 수보다 크게 보므로 따로 뺀다.
 */
import type {
  SopInboxDb,
  SopInboxEmbeddingSetting,
} from './sop-inbox-item.query';
import type { SopInboxSimilarityPair } from './sop-inbox-grouping';

// `vectors` 는 길이가 긴 벡터를 압축된 저장 형태에서 한 번만 풀게 한다. 바로 견주면 쌍마다 다시 푼다.
// `OFFSET 0` 은 유사도 식이 조건마다 되풀이 계산되지 않게 하위 조회를 합치지 못하게 한다.
const SIMILARITY_SQL = `
WITH vectors AS MATERIALIZED (
  SELECT i.trace_event_id AS id,
         n.bucket,
         i.embedding::real[]::vector AS embedding,
         vector_dims(i.embedding) AS dims
  FROM unnest($1::bigint[], $2::int[]) AS n(id, bucket)
  JOIN sop_inbox_item i ON i.trace_event_id = n.id
  WHERE i.embedding IS NOT NULL
    AND i.embedding_config_id = $3
    AND i.embedding_model = $4
)
SELECT a.id::text AS a, b.id::text AS b, s.similarity
FROM vectors a
JOIN vectors b ON b.bucket = a.bucket AND b.id > a.id
CROSS JOIN LATERAL (
  SELECT CASE WHEN a.dims = b.dims
              THEN 1 - (a.embedding <=> b.embedding)
         END AS similarity
  OFFSET 0
) s
WHERE s.similarity >= $5
  AND s.similarity <> 'NaN'::float8`;

/** 같은 번호의 항목끼리 견줘 유사도가 `threshold` 이상인 쌍만 돌려준다. */
export async function findSimilarInboxPairs(
  db: SopInboxDb,
  setting: SopInboxEmbeddingSetting,
  targets: { ids: readonly number[]; buckets: readonly number[] },
  threshold: number,
): Promise<SopInboxSimilarityPair[]> {
  if (targets.ids.length < 2) return [];
  const rows = await db.query<{ a: string; b: string; similarity: number }[]>(
    SIMILARITY_SQL,
    [
      [...targets.ids],
      [...targets.buckets],
      setting.configId,
      setting.model,
      threshold,
    ],
  );
  return rows.map((row) => ({
    a: Number(row.a),
    b: Number(row.b),
    similarity: Number(row.similarity),
  }));
}
