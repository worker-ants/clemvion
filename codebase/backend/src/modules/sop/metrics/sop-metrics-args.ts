/**
 * `report:sop-metrics` 명령줄 인자. 근거: NERV `CLE-SOP-EVAL` 「제품 지표」(범위는 워크스페이스 · 기간 · 절차집).
 *
 * 기간은 `[from, to)` 다. 날짜만 주면 UTC 자정으로 읽는다. 시각을 주면 시간대(`Z` 나 `+09:00`)가 있어야 한다.
 * 시간대 없는 시각은 서버 시간대에 따라 뜻이 달라져서 받지 않는다.
 */

export interface SopMetricsArgs {
  workspaceId: string;
  /** 포함 */
  from: Date;
  /** 제외 */
  to: Date;
  /** null 이면 모든 절차집 */
  bookId: string | null;
}

export class SopMetricsArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SopMetricsArgsError';
  }
}

export const SOP_METRICS_USAGE = [
  '사용법: pnpm --filter backend run report:sop-metrics -- --workspace-id <uuid> --from <날짜|시각> --to <날짜|시각>',
  '          [--book-id <uuid>]',
  '  기간은 [from, to) 다. 날짜(2026-12-01)는 UTC 자정이고 시각에는 시간대(Z, +09:00)를 붙인다.',
].join('\n');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
const VALUE_FLAGS = ['--workspace-id', '--from', '--to', '--book-id'] as const;

/** `process.argv.slice(2)` 를 읽는다. `--flag value` 와 `--flag=value` 를 받는다. */
export function parseSopMetricsArgs(argv: readonly string[]): SopMetricsArgs {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    // pnpm 이 넘기는 구분자
    if (arg === '--') continue;
    const eq = arg.indexOf('=');
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    if (!(VALUE_FLAGS as readonly string[]).includes(name)) {
      throw new SopMetricsArgsError(`모르는 인자: ${arg}`);
    }
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined || value === '' || value.startsWith('--')) {
      throw new SopMetricsArgsError(`${name} 에 값이 없다`);
    }
    if (values.has(name)) {
      throw new SopMetricsArgsError(`${name} 를 두 번 줬다`);
    }
    values.set(name, value);
  }

  const workspaceId = values.get('--workspace-id');
  if (workspaceId === undefined) {
    throw new SopMetricsArgsError('--workspace-id 가 없다');
  }
  if (!UUID.test(workspaceId)) {
    throw new SopMetricsArgsError('--workspace-id 는 UUID 다');
  }
  const fromText = values.get('--from');
  if (fromText === undefined) throw new SopMetricsArgsError('--from 이 없다');
  const toText = values.get('--to');
  if (toText === undefined) throw new SopMetricsArgsError('--to 가 없다');
  const bookId = values.get('--book-id') ?? null;
  if (bookId !== null && !UUID.test(bookId)) {
    throw new SopMetricsArgsError('--book-id 는 UUID 다');
  }

  const from = parseInstant('--from', fromText);
  const to = parseInstant('--to', toText);
  if (from.getTime() >= to.getTime()) {
    throw new SopMetricsArgsError('--from 은 --to 보다 앞이어야 한다');
  }
  return { workspaceId, from, to, bookId };
}

function parseInstant(name: string, text: string): Date {
  const match = ISO.exec(text);
  if (match) {
    const [, y, m, d, hh = '0', mm = '0', ss = '0'] = match;
    const year = Number(y);
    const month = Number(m);
    const day = Number(d);
    // Date 는 2월 30일을 3월 2일로 넘긴다. 날짜 · 시각 칸을 직접 확인한다.
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const valid =
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= daysInMonth &&
      Number(hh) < 24 &&
      Number(mm) < 60 &&
      Number(ss) < 60;
    const date = new Date(match[4] === undefined ? `${text}T00:00:00Z` : text);
    if (valid && !Number.isNaN(date.getTime())) return date;
  }
  throw new SopMetricsArgsError(
    `${name} 는 날짜(2026-12-01)나 시간대가 있는 시각(2026-12-01T09:00:00+09:00)이다: ${text}`,
  );
}
