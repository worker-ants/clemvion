/**
 * SOP 제품 지표 리포트. 근거: NERV `CLE-SOP-EVAL` 「제품 지표」, REQ-SOPEVAL-026.
 *
 *   pnpm --filter backend run report:sop-metrics -- --workspace-id <uuid> --from 2026-12-01 --to 2026-12-08 [--book-id <uuid>]
 *
 * DB 를 읽기만 한다. 결과 JSON 을 표준 출력에 쓴다. 인자가 틀리면 종료 코드 2, 실패하면 1 이다.
 */
import * as path from 'path';
import * as dotenv from 'dotenv';
import { DataSource } from 'typeorm';
import { databaseConfig } from '../common/config/database.config';
import {
  parseSopMetricsArgs,
  SOP_METRICS_USAGE,
  SopMetricsArgsError,
  type SopMetricsArgs,
} from '../modules/sop/metrics/sop-metrics-args';
import { buildSopMetricsReport } from '../modules/sop/metrics/sop-metrics-report';

// `codebase/backend/.env` 를 읽는다. 이미 있는 환경 변수는 덮지 않는다.
dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

async function main(): Promise<void> {
  let args: SopMetricsArgs;
  try {
    args = parseSopMetricsArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof SopMetricsArgsError) {
      console.error(err.message);
      console.error(SOP_METRICS_USAGE);
      process.exitCode = 2;
      return;
    }
    throw err;
  }

  const db = databaseConfig();
  const ds = new DataSource({
    type: 'postgres',
    host: db.host,
    port: db.port,
    username: db.username,
    password: db.password,
    database: db.database,
  });
  await ds.initialize();
  try {
    const report = await buildSopMetricsReport(ds, args);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await ds.destroy();
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(
      'report:sop-metrics failed:',
      err instanceof Error ? err.message : err,
    );
    process.exit(1);
  });
}
