/**
 * RAG 검색 지표 러너 (P0 Phase 1).
 *
 * SoT: CLE-KB-EVAL.
 *
 * 골든셋(golden.json)을 `RagSearchService.searchWithMeta()` 로 돌려 Recall@k /
 * Precision@k / MRR / nDCG@k / hit-rate@k 를 산출한다. 결정적 지표 계산은
 * retrieval-metrics.ts(순수 TS) 가 담당. `--fail-under` 로 CI 게이트화 가능.
 *
 * 해석: 자동 합성 silver 골든셋의 절대값은 신뢰하지 말고 변경 전후 **상대 회귀**
 * (off vs cross_encoder, PR 전후) 비교로만 사용한다.
 *
 * 사용:
 *   npx ts-node src/scripts/eval-retrieval.ts [--golden eval/golden.json] \
 *     [--ks 1,3,5,10] [--top-k 10] [--threshold 0] [--out report.json] \
 *     [--fail-metric hitRate|recall|ndcg|precision|mrr] [--fail-k 5] [--fail-under 0.6]
 *
 * 참고: --fail-metric mrr 시 --fail-k 는 무시되고 maxK(--ks 최댓값) 기반 MRR 이
 * 사용된다. mrr 은 단일 스칼라이며 k 파라미터를 갖지 않기 때문이다.
 */
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { isAbsolute, relative, resolve, sep } from 'path';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import pLimit from 'p-limit';
import { z } from 'zod';
import { EvalCliModule } from '../modules/knowledge-base/eval/eval-cli.module';
import { RagSearchService } from '../modules/knowledge-base/search/rag-search.service';
import {
  AggregateMetrics,
  EvalReport,
  evaluateRetrieval,
  RetrievedChunk,
} from '../modules/knowledge-base/eval/retrieval-metrics';
import { parseCliFlag } from './cli-utils';

const SEARCH_CONCURRENCY = 4;
const DEFAULT_GOLDEN = 'eval/golden.json';

/** UUID v4 형식 정규식 — kbId 사전 검증에 사용. */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 골든셋 JSON 런타임 스키마(zod). 필수 구조만 검증하며, 알 수 없는 필드는 통과. */
const GoldenEntrySchema = z.object({
  id: z.string().min(1),
  query: z.string().min(1),
  language: z.enum(['ko', 'en']),
  knowledgeBaseId: z.string().regex(UUID_RE, 'knowledgeBaseId must be a UUID'),
  goldChunkIds: z.array(z.string()),
  shouldRetrieve: z.boolean(),
  source: z.enum(['synthetic', 'mined', 'manual']),
  reviewed: z.boolean(),
  difficulty: z.enum(['single', 'multi', 'paraphrase']),
});

const GoldenSetSchema = z.object({
  meta: z.object({ version: z.literal(1) }),
  entries: z.array(GoldenEntrySchema),
});

/** 에러 유형만 돌려준다. 문장에는 DB 호스트명 · 쿼리 · API 키 접두어가 섞일 수 있어 찍지 않는다. */
function errorKind(err: unknown): string {
  return err instanceof Error ? err.constructor.name : 'UnknownError';
}

function fmt(v: number): string {
  return Number.isNaN(v) ? '  n/a' : v.toFixed(3);
}

function printAggregate(
  title: string,
  agg: AggregateMetrics,
  ks: number[],
): void {
  console.log(`\n## ${title} (n=${agg.count})`);
  console.log(`  MRR@max: ${fmt(agg.mrr)}`);
  const header = ks.map((k) => `@${k}`.padStart(7)).join('');
  console.log(`  metric ${header}`);
  const row = (name: string, m: Record<number, number>) =>
    console.log(
      `  ${name.padEnd(6)} ${ks.map((k) => fmt(m[k]).padStart(7)).join('')}`,
    );
  row('recall', agg.recall);
  row('prec', agg.precision);
  row('hit', agg.hitRate);
  row('ndcg', agg.ndcg);
}

type ParsedGoldenSet = z.infer<typeof GoldenSetSchema>;

interface EvalOptions {
  ks: number[];
  topK: number;
  threshold: number;
  /** 리포트를 쓸 절대 경로. 없으면 쓰지 않는다. */
  outPath?: string;
}

/** 골든셋을 읽고 검증한다. 쓸 수 없으면 이유를 찍고 종료 코드 1 로 끝낸다. */
function loadGoldenSet(goldenPath: string): ParsedGoldenSet {
  if (!existsSync(goldenPath)) {
    console.error(`골든셋 파일 없음: ${goldenPath}`);
    process.exit(1);
  }
  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(readFileSync(goldenPath, 'utf8'));
  } catch {
    console.error(`골든셋 파일 파싱 실패: ${goldenPath}`);
    process.exit(1);
  }
  const schemaResult = GoldenSetSchema.safeParse(rawParsed);
  if (!schemaResult.success) {
    console.error(
      `골든셋 스키마 검증 실패:\n${schemaResult.error.issues
        .slice(0, 5)
        .map((i) => `  ${i.path.join('.')}: ${i.message}`)
        .join('\n')}`,
    );
    process.exit(1);
  }
  if (!schemaResult.data.entries.length) {
    console.error('골든셋에 entry 가 없습니다.');
    process.exit(1);
  }
  return schemaResult.data;
}

/** 절대 경로 `target` 이 `base` 아래에 있지 않은지 본다. `base` 자신은 밖으로 보지 않는다. */
export function isOutsideDir(base: string, target: string): boolean {
  const fromBase = relative(base, target);
  return (
    fromBase === '..' || fromBase.startsWith(`..${sep}`) || isAbsolute(fromBase)
  );
}

/** 검색과 출력 옵션을 명령줄에서 읽는다. `--out` 은 현재 디렉터리 아래만 받는다. */
function readEvalOptions(): EvalOptions {
  const ksParsed = (parseCliFlag('--ks') ?? '1,3,5,10')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  const ks = ksParsed.length > 0 ? ksParsed : [1, 3, 5, 10];
  if (ksParsed.length === 0 && parseCliFlag('--ks') !== undefined) {
    console.warn(
      '경고: --ks 에 유효한 양정수가 없어 기본값 [1,3,5,10] 을 사용합니다.',
    );
  }

  const out = parseCliFlag('--out');
  const outPath = out ? resolve(process.cwd(), out) : undefined;
  if (outPath && isOutsideDir(process.cwd(), outPath)) {
    console.error(`--out 경로가 현재 디렉터리 밖을 가리킵니다: ${outPath}`);
    process.exit(1);
  }

  return {
    ks,
    topK: Number(parseCliFlag('--top-k') ?? Math.max(...ks)),
    threshold: Number(parseCliFlag('--threshold') ?? 0),
    outPath,
  };
}

/**
 * 골든셋이 가리키는 저장소들의 워크스페이스를 한 번에 조회한다. 키는 소문자 저장소 ID 이고 없는 저장소는 결과에
 * 없다. 조회에 실패하면 에러 유형을 찍고 빈 표를 돌려준다.
 */
export async function loadWorkspaceIds(
  dataSource: Pick<DataSource, 'query'>,
  kbIds: string[],
): Promise<Map<string, string>> {
  try {
    const rows = await dataSource.query<
      Array<{ id: string; workspace_id: string }>
    >(
      `SELECT id, workspace_id FROM knowledge_base WHERE id = ANY($1::uuid[])`,
      [[...new Set(kbIds.map((id) => id.toLowerCase()))]],
    );
    return new Map(rows.map((r) => [r.id, r.workspace_id]));
  } catch (err) {
    console.warn(`워크스페이스 조회 실패: [${errorKind(err)}]`);
    return new Map();
  }
}

/**
 * entry 마다 검색한다. 검색에 실패한 entry 는 빈 결과로 둔다. 워크스페이스를 모르는 entry 는 검색하지 않고
 * `evaluated` 에서도 빠지므로 지표에 들어가지 않는다.
 */
export async function searchEntries(
  ragSearch: Pick<RagSearchService, 'searchWithMeta'>,
  workspaceIds: Map<string, string>,
  entries: ParsedGoldenSet['entries'],
  { topK, threshold }: Pick<EvalOptions, 'topK' | 'threshold'>,
): Promise<{
  retrievedByEntryId: Record<string, RetrievedChunk[]>;
  evaluated: ParsedGoldenSet['entries'];
}> {
  const limit = pLimit(SEARCH_CONCURRENCY);
  const retrievedByEntryId: Record<string, RetrievedChunk[]> = {};
  const targets = entries.flatMap((entry) => {
    const workspaceId = workspaceIds.get(entry.knowledgeBaseId.toLowerCase());
    return workspaceId ? [{ entry, workspaceId }] : [];
  });
  let searched = 0;

  await Promise.all(
    targets.map(({ entry, workspaceId }) =>
      limit(async () => {
        try {
          const { results } = await ragSearch.searchWithMeta(
            entry.query,
            [entry.knowledgeBaseId],
            workspaceId,
            { topK, threshold },
          );
          retrievedByEntryId[entry.id] = results.map((r) => ({
            chunkId: r.chunkId,
            score: r.score,
          }));
        } catch (err) {
          console.warn(`entry ${entry.id} 검색 실패: [${errorKind(err)}]`);
          retrievedByEntryId[entry.id] = [];
        } finally {
          searched += 1;
          if (searched % 20 === 0 || searched === targets.length) {
            console.log(`  검색 ${searched}/${targets.length}`);
          }
        }
      }),
    ),
  );
  return { retrievedByEntryId, evaluated: targets.map(({ entry }) => entry) };
}

/** 골든셋을 검색해 지표를 낸다. `skipped` 는 워크스페이스를 몰라 평가에서 뺀 항목 수다. */
export async function evaluateGoldenSet(
  dataSource: Pick<DataSource, 'query'>,
  ragSearch: Pick<RagSearchService, 'searchWithMeta'>,
  goldenSet: ParsedGoldenSet,
  options: Pick<EvalOptions, 'ks' | 'topK' | 'threshold'>,
): Promise<{ report: EvalReport; skipped: number }> {
  const workspaceIds = await loadWorkspaceIds(
    dataSource,
    goldenSet.entries.map((entry) => entry.knowledgeBaseId),
  );
  const { retrievedByEntryId, evaluated } = await searchEntries(
    ragSearch,
    workspaceIds,
    goldenSet.entries,
    options,
  );
  return {
    report: evaluateRetrieval(
      { ...goldenSet, entries: evaluated },
      retrievedByEntryId,
      options.ks,
    ),
    skipped: goldenSet.entries.length - evaluated.length,
  };
}

function printReport(
  report: EvalReport,
  {
    goldenPath,
    skipped,
    topK,
    threshold,
  }: EvalOptions & { goldenPath: string; skipped: number },
): void {
  console.log(
    `\n# RAG 검색 지표 — entry ${report.totalEntries} (positive ${report.overall.count}, negative ${report.negatives.count}, ws-skip ${skipped})`,
  );
  console.log(
    `골든셋: ${goldenPath} | topK=${topK} threshold=${threshold} | [주의] silver 절대값 신뢰 금지, 상대비교 전용`,
  );
  printAggregate('Overall', report.overall, report.ks);
  for (const lang of Object.keys(report.byLanguage) as Array<'ko' | 'en'>) {
    const agg = report.byLanguage[lang];
    if (agg) printAggregate(`Language=${lang}`, agg, report.ks);
  }
  if (report.negatives.count > 0) {
    console.log(
      `\n## Negatives (n=${report.negatives.count}) retrievedAnyRate=${fmt(report.negatives.retrievedAnyRate)} (정보지표)`,
    );
  }
}

/**
 * `--fail-metric` 과 `--fail-under` 를 함께 주면 전체 지표를 기준값과 견준다. 통과하거나 게이트를 쓰지 않으면 0,
 * 평가한 항목이나 지표 값이 없거나 기준값이 숫자가 아니면 3, 기준에 못 미치면 4 를 돌려준다.
 */
export function checkGate(report: EvalReport): 0 | 3 | 4 {
  const failMetric = parseCliFlag('--fail-metric');
  const failUnder = parseCliFlag('--fail-under');
  if (!failMetric || failUnder === undefined) return 0;

  const failKRaw = parseCliFlag('--fail-k');
  const failK = Number(failKRaw ?? report.maxK);
  if (failMetric === 'mrr' && failKRaw !== undefined) {
    console.warn(
      `경고: --fail-metric mrr 시 --fail-k(${failKRaw})는 무시됩니다. ` +
        `MRR 은 maxK(${report.maxK}) 기반 단일 스칼라입니다.`,
    );
  }
  // 빈 문자열은 Number 로 0 이 되어 게이트가 늘 통과하므로 숫자가 아닌 값으로 다룬다.
  const threshNum = failUnder.trim() === '' ? NaN : Number(failUnder);
  const metricMap: Record<string, Record<number, number> | number> = {
    recall: report.overall.recall,
    precision: report.overall.precision,
    hitRate: report.overall.hitRate,
    ndcg: report.overall.ndcg,
    mrr: report.overall.mrr,
  };
  const picked = metricMap[failMetric];
  const value = typeof picked === 'number' ? picked : picked?.[failK];
  if (
    report.overall.count === 0 ||
    value === undefined ||
    Number.isNaN(value) ||
    Number.isNaN(threshNum)
  ) {
    console.error(
      `\n게이트 평가 불가: metric=${failMetric} k=${failK} 기준=${failUnder} 평가 항목 ${report.overall.count}개`,
    );
    return 3;
  }
  if (value < threshNum) {
    console.error(
      `\n[FAIL] 게이트 실패: ${failMetric}@${failK}=${value.toFixed(3)} < ${threshNum}`,
    );
    return 4;
  }
  console.log(
    `\n[PASS] 게이트 통과: ${failMetric}@${failK}=${value.toFixed(3)} ≥ ${threshNum}`,
  );
  return 0;
}

async function main(): Promise<void> {
  const goldenPath = resolve(
    process.cwd(),
    parseCliFlag('--golden') ?? DEFAULT_GOLDEN,
  );
  const goldenSet = loadGoldenSet(goldenPath);
  const options = readEvalOptions();

  const app = await NestFactory.createApplicationContext(EvalCliModule, {
    logger: ['error', 'warn'],
  });
  try {
    const { report, skipped } = await evaluateGoldenSet(
      app.get(DataSource),
      app.get(RagSearchService),
      goldenSet,
      options,
    );
    printReport(report, { ...options, goldenPath, skipped });
    if (options.outPath) {
      writeFileSync(
        options.outPath,
        `${JSON.stringify(report, null, 2)}\n`,
        'utf8',
      );
      console.log(`\n리포트 기록: ${options.outPath}`);
    }

    process.exitCode = checkGate(report);
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`치명 오류 [${errorKind(err)}]: 실행 중단`);
    process.exit(1);
  });
}
