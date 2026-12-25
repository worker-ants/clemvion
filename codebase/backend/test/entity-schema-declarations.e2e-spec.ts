import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import type { DataSourceOptions, EntityMetadata } from 'typeorm';
// `SqlInMemory` 는 typeorm 루트(`index.d.ts`)에서 export 되지 않아 서브패스로 가져온다.
import type { SqlInMemory } from 'typeorm/driver/SqlInMemory';

import { ROOT_ENTITIES } from '../src/database/root-entities';
import { ModelConfig } from '../src/modules/model-config/entities/model-config.entity';
import { WorkflowAssistantSession } from '../src/modules/workflow-assistant/entities/workflow-assistant-session.entity';
import { createDbClient } from './helpers/db';

/**
 * e2e: 엔티티가 선언한 인덱스 · 유니크 · CHECK · FK 가 실제 DB 에 **그대로** 있다.
 *
 * `synchronize: false` 라 스키마의 SoT 는 Flyway 마이그레이션이고, 엔티티 데코레이터는 DB 를 바꾸지 않는다.
 * 그래서 선언이 틀려도 아무것도 깨지지 않는다 — 읽는 사람만 속는다(없는 인덱스를 믿고 쿼리를 짜고, 없는 CHECK 를
 * 믿고 앱 검사를 뺀다). 사람이 세 번 손으로 고쳤는데도 여덟 곳이 남아 있었다.
 * 근거·실측: `plan/complete/entity-schema-declaration-drift.md`.
 *
 * **인덱스 · 제약 층의 방향은 한쪽이다** — 선언이 있으면 DB 에도 그대로 있어야 한다. DB 에만 있는 인덱스(선언 생략)는
 * 결함이 아니다. 인덱스 방향(`DESC`)은 TypeORM `@Index` 가 표현하지 못해 보지 않는다.
 *
 * **컬럼 층은 양방향이다** — «컬럼» 테스트가 TypeORM 스키마 비교기(synchronize 가 실행할 DDL 을 기록만 하는 `log()`)로
 * 컬럼 정의(타입 · NULL · 기본값 · enum 타입 이름 · 추가 · 삭제)를 본다. DB 에만 있는 컬럼도 `DROP COLUMN` 으로 걸리므로,
 * 선언을 일부러 생략한 컬럼은 `UNDECLARED_COLUMNS` 에 이유와 함께 적는다. 근거·실측:
 * `plan/complete/entity-column-declaration-drift.md`. 그 뒤 두 테스트가 이 층의 빈칸을 막는다 — 비교기 연결이 정말 읽기 전용인가
 * (예방 계층의 회귀), 새로 선언한 기본값이 insert 뒤 돌아오는가. 근거: `plan/complete/column-guard-gaps.md`.
 *
 * **FK 는 범위 컬럼을 덧붙인 복합 FK 도 같은 FK 로 본다** — 선두 컬럼 · 참조 테이블 · 삭제 동작이 같고 둘째 컬럼이 자식과
 * 부모 모두 같은 범위 컬럼(`workspace_id` · `workflow_id`)이면 단일 `@ManyToOne` 선언과 같다. 그런 복합 FK 의 SET NULL 은
 * 참조 컬럼만 비워야 한다(`sameRelationColumns` · `scopedSetNullKeepsScope`, V141~V146).
 *
 * 부분 조건과 CHECK 식은 **문자열로 비교하지 않는다**. 선언의 식으로 임시 테이블(`LIKE` 원본)에 같은 인덱스 · 제약을
 * 실제로 만들고, Postgres 가 정규화한 정의끼리 비교한다 — 표기가 달라도(`!=` / `<>`, `IN (…)` / `= ANY (…)`) 같은
 * 식이면 같다. 만들 수 없는 식(식 전체를 큰따옴표로 감싸 컬럼 이름이 된 것)은 그 자체로 실패다.
 * 전부 한 트랜잭션 안에서 하고 ROLLBACK 한다 — 임시 테이블도 인덱스도 남지 않는다.
 */

/**
 * Postgres 데이터 소스 옵션. typeorm 1 에서 서브패스 타입 이름이 `PostgresConnectionOptions` 에서
 * `PostgresDataSourceOptions` 로 바뀌었다. 루트가 내보내는 `DataSourceOptions` 에서 뽑아 서브패스 이름에 기대지 않는다.
 */
type PostgresOptions = Extract<DataSourceOptions, { type: 'postgres' }>;

/** `pg_constraint.confdeltype` · `confupdtype` 코드 → TypeORM 이 메타데이터에 채우는 이름. */
const FK_ACTION: Readonly<Record<string, string>> = {
  a: 'NO ACTION',
  r: 'RESTRICT',
  c: 'CASCADE',
  n: 'SET NULL',
  d: 'SET DEFAULT',
};

/**
 * 컬럼 층에서 선언을 **일부러 생략한** 컬럼. TypeORM 비교기는 이것을 «DB 에만 있는 컬럼» 으로 보고 `DROP COLUMN` 을 낸다.
 * 키는 비교기가 내는 문 그대로(공백 정규화), 값은 생략한 이유. 새 생략은 여기에 이유와 함께 더한다.
 */
const UNDECLARED_COLUMNS: ReadonlyMap<string, string> = new Map([
  [
    'ALTER TABLE "document_chunk" DROP COLUMN "embedding"',
    '`vector` — TypeORM 이 모르는 타입이라 원시 SQL 로만 다룬다',
  ],
  [
    'ALTER TABLE "agent_memory" DROP COLUMN "embedding"',
    '`vector` — TypeORM 이 모르는 타입이라 원시 SQL 로만 다룬다',
  ],
  [
    'ALTER TABLE "sop_inbox_item" DROP COLUMN "embedding"',
    '`vector` — TypeORM 이 모르는 타입이라 원시 SQL 로만 다룬다',
  ],
]);

/**
 * 비교기 `upQueries` 중 **컬럼 정의**(추가 · 삭제 · 타입 · NULL · 기본값 · enum 타입 · 이름)를 바꾸는 문.
 * 나머지(FK · 인덱스 · 유니크를 이름 차이로 지웠다 다시 만드는 문, DB 에만 있는 `COMMENT ON`)는 선언의 사실과 무관해 보지 않는다 —
 * 인덱스 · 제약 층은 앞의 세 테스트가 이름까지 따로 본다.
 */
const COLUMN_LEVEL: ReadonlyArray<RegExp> = [
  /^ALTER TABLE "[^"]+" ADD "/,
  /\bDROP COLUMN\b/,
  /\bALTER COLUMN\b/,
  /\bRENAME COLUMN\b/,
  /^(ALTER|CREATE|DROP) TYPE\b/,
];

/**
 * 비교기가 **실제로 낸** 문장 표본 — 일회용 DB(V001~V132)에 엔티티 뮤턴트(컬럼 추가 · 이름 변경 · uuid 추론 · enum 이름 ·
 * 기본값)를 걸어 채집했다(2026-09-19, TypeORM 0.3.31). 패턴이 무엇을 잡고 무엇을 흘려보내는지 DB 없이 고정한다 — 고친 엔티티에선
 * 컬럼 층 문이 나오지 않으므로, 이 표본이 없으면 다섯 패턴 중 어느 것이 깨져도 라이브 테스트는 계속 GREEN 이다.
 */
const COLUMN_LEVEL_SAMPLES: {
  readonly caught: readonly string[];
  readonly ignored: readonly string[];
} = {
  // 각 표본 위 주석: 그 표본을 낸 뮤턴트 → 그것을 잡는 `COLUMN_LEVEL` 패턴.
  caught: [
    // DB 에 없는 컬럼을 선언 → `ADD "`
    'ALTER TABLE "alert_rule" ADD "probe_extra" text',
    // uuid 컬럼을 관계 없이 선언해 varchar 로 추론 — 비교기는 지우고 다시 만든다 → `DROP COLUMN` · `ADD "`
    'ALTER TABLE "alert_rule" DROP COLUMN "workspace_id"',
    'ALTER TABLE "alert_rule" ADD "workspace_id" character varying NOT NULL',
    // 컬럼 이름을 바꿔 선언 → `RENAME COLUMN`
    'ALTER TABLE "alert_rule" RENAME COLUMN "workflow_id" TO "workflow_ref"',
    // enum 타입 이름을 생략(TypeORM 기본 이름으로 추론) → `(ALTER|CREATE|DROP) TYPE` 셋 · `ALTER COLUMN`
    'ALTER TYPE "public"."node_category" RENAME TO "node_category_old"',
    `CREATE TYPE "public"."node_category_enum" AS ENUM('trigger', 'logic', 'flow', 'ai', 'integration', 'data', 'presentation')`,
    'ALTER TABLE "node" ALTER COLUMN "category" TYPE "public"."node_category_enum" USING "category"::"text"::"public"."node_category_enum"',
    'DROP TYPE "public"."node_category_old"',
    // DB 기본값이 있는 컬럼에서 `default` 를 생략 → `ALTER COLUMN`
    'ALTER TABLE "model_config" ALTER COLUMN "kind" DROP DEFAULT',
  ],
  ignored: [
    'COMMENT ON COLUMN "user"."pending_email" IS NULL',
    'ALTER TABLE "alert_rule" DROP CONSTRAINT "alert_rule_workspace_id_fkey"',
    'ALTER TABLE "workspace_member" ADD CONSTRAINT "UQ_0eab76d5a9c509930a9f3d7a104" UNIQUE ("workspace_id", "user_id")',
    'DROP INDEX "public"."idx_alert_rule_workspace"',
    'CREATE INDEX "idx_alert_rule_workspace" ON "alert_rule" ("workspace_id")',
  ],
};

function isColumnLevel(statement: string): boolean {
  return COLUMN_LEVEL.some((rx) => rx.test(statement));
}

interface DbIndex {
  name: string;
  uniq: boolean;
  pred: string | null;
  cols: Array<string | null>;
}

interface DbForeignKey {
  name: string;
  reftbl: string;
  del: string;
  upd: string;
  cols: string[];
  refcols: string[];
  /** `ON DELETE SET NULL (…)` 의 컬럼 목록(`confdelsetcols`). 목록이 없으면 빈 배열이다. */
  setnull: string[];
}

type IndexDecl = EntityMetadata['indices'][number];
type ForeignKeyDecl = EntityMetadata['foreignKeys'][number];

function nameOrNone(name: string | undefined): string {
  return name ?? '이름 없음';
}

function describeDbIndex(r: DbIndex): string {
  const unique = r.uniq ? ' UNIQUE' : '';
  const where = r.pred ? ` WHERE ${r.pred}` : '';
  return `${r.name}(${r.cols.join(', ')})${unique}${where}`;
}

function describeIndexDecl(
  meta: EntityMetadata,
  idx: IndexDecl,
  cols: string[],
): string {
  const unique = idx.isUnique ? ' UNIQUE' : '';
  const where = idx.where ? ` WHERE ${idx.where}` : '';
  const decl = `@Index(${nameOrNone(idx.givenName)})`;
  return `${meta.name} ${decl} ${meta.tableName} (${cols.join(', ')})${unique}${where}`;
}

function fkActions(onDelete: string, onUpdate: string): string {
  return `ON DELETE ${onDelete} ON UPDATE ${onUpdate}`;
}

function describeForeignKeyDecl(
  meta: EntityMetadata,
  fk: ForeignKeyDecl,
): string {
  const from = `${meta.tableName} (${fk.columnNames.join(', ')})`;
  const to = `${fk.referencedTablePath} (${fk.referencedColumnNames.join(', ')})`;
  const actions = fkActions(
    fk.onDelete ?? 'NO ACTION',
    fk.onUpdate ?? 'NO ACTION',
  );
  return `${meta.name} FK ${from} → ${to} ${actions}`;
}

function describeDbForeignKey(r: DbForeignKey): string {
  // 복합 FK 의 SET NULL 은 비우는 컬럼까지 적어야 선언과 무엇이 다른지 보인다(목록이 없으면 범위 컬럼까지 비운다)
  const setNull =
    r.del === 'n' && r.cols.length > 1
      ? ` 비우는 컬럼 (${r.setnull.length > 0 ? r.setnull.join(', ') : '목록 없음 — 전부'})`
      : '';
  return `${r.name} (${r.cols.join(', ')}) ${fkActions(FK_ACTION[r.del], FK_ACTION[r.upd])}${setNull}`;
}

/**
 * 같은 정의가 하나도 없으면 `missing` 을, 있는데 선언한 이름이 그중에 없으면 «이름이 다르다» 를 남긴다.
 * 이름은 선언이 적었을 때만 본다 — 이름 없는 선언은 이름을 주장하지 않는다.
 */
function reportMatch(
  problems: string[],
  label: string,
  matches: ReadonlyArray<{ name: string }>,
  givenName: string | undefined,
  missing: string,
): void {
  if (matches.length === 0) {
    problems.push(`${label} — ${missing}`);
  } else if (givenName && !matches.some((m) => m.name === givenName)) {
    const actual = matches.map((m) => m.name).join(' · ');
    problems.push(`${label} — 이름이 다르다. 실제: ${actual}`);
  }
}

function dataSourceOptions(): PostgresOptions {
  return {
    type: 'postgres',
    host: process.env.DB_HOST ?? 'postgres',
    port: Number(process.env.DB_PORT ?? '5432'),
    username: process.env.DB_USERNAME ?? 'clemvion',
    password: process.env.DB_PASSWORD ?? 'clemvion-e2e',
    database: process.env.DB_DATABASE ?? 'clemvion_e2e',
    // `ROOT_ENTITIES` 는 `readonly` 튜플이라 펼쳐 넘긴다 — `app.module.ts` 와 같은 형태.
    entities: [...ROOT_ENTITIES],
    synchronize: false,
  };
}

/**
 * 비교기(`createSchemaBuilder().log()`) 전용 연결 — **읽기 전용 세션**이다. `log()` 가 DB 를 바꾸지 않는다는 것은 TypeORM 소스로 확인한
 * 전제이지 공개 계약이 아니라, 그 전제가 깨져 DDL 을 실행하려 들면 Postgres 가 거부하게 한다. 컬럼 층 테스트와 «읽기 전용인가»
 * 테스트가 **이 한 함수**를 쓴다 — 여기서 옵션을 지우면 뒤쪽 테스트가 RED 다(컬럼 층 테스트는 탐지만 하므로 그대로 GREEN 이다).
 */
function readOnlyDataSourceOptions(): PostgresOptions {
  return {
    ...dataSourceOptions(),
    // 초기화가 `CREATE EXTENSION IF NOT EXISTS "uuid-ossp"` 를 시도하지 않게 — 읽기 전용 세션이 거부하고 TypeORM 이
    // 그 실패를 조용히 삼키던 쓰기 시도다(Postgres 로그로 확인). 확장은 마이그레이션이 이미 설치했다.
    installExtensions: false,
    extra: { options: '-c default_transaction_read_only=on' },
  };
}

describe('엔티티 스키마 선언 ↔ 실제 DB (인덱스 · 제약은 선언 → DB, 컬럼 정의는 양방향)', () => {
  let db: Client;
  let ds: DataSource;
  let probeSeq = 0;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    ds = new DataSource(dataSourceOptions());
    await ds.initialize();
  });

  afterAll(async () => {
    await ds?.destroy();
    await db?.end();
  });

  /** 트랜잭션 안에서 `fn` 을 돌리고 무조건 ROLLBACK 한다. */
  async function inRolledBackTx<T>(fn: () => Promise<T>): Promise<T> {
    await db.query('BEGIN');
    try {
      return await fn();
    } finally {
      await db.query('ROLLBACK');
    }
  }

  /** SAVEPOINT 로 감싸 실패해도 트랜잭션을 살린다. 실패하면 Postgres 오류 메시지를 돌려준다. */
  async function attempt<T>(
    fn: () => Promise<T>,
  ): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
    await db.query('SAVEPOINT probe');
    try {
      const value = await fn();
      await db.query('RELEASE SAVEPOINT probe');
      return { ok: true, value };
    } catch (err_: unknown) {
      await db.query('ROLLBACK TO SAVEPOINT probe');
      return {
        ok: false,
        error: err_ instanceof Error ? err_.message : String(err_),
      };
    }
  }

  function qualified(table: string): string {
    return `public.${db.escapeIdentifier(table)}`;
  }

  /** 원본과 같은 컬럼(타입 포함)을 가진 빈 임시 테이블. `LIKE` 기본이라 CHECK · 인덱스는 따라오지 않는다(NOT NULL 만). */
  async function probeTable(table: string): Promise<string> {
    probeSeq += 1;
    const name = `schema_decl_probe_${probeSeq}`;
    await db.query(`CREATE TEMP TABLE ${name} (LIKE ${qualified(table)})`);
    return name;
  }

  async function realIndexes(table: string): Promise<DbIndex[]> {
    const { rows } = await db.query<DbIndex>(
      `SELECT i.relname AS name,
              ix.indisunique AS uniq,
              pg_get_expr(ix.indpred, ix.indrelid) AS pred,
              ARRAY(SELECT a.attname::text
                      FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                      LEFT JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
                     ORDER BY k.ord) AS cols
         FROM pg_index ix
         JOIN pg_class i ON i.oid = ix.indexrelid
        WHERE ix.indrelid = $1::regclass
          AND ix.indisvalid`,
      [qualified(table)],
    );
    return rows;
  }

  // 아래 두 함수는 식을 이스케이프 없이 SQL 에 이어 붙인다. 식은 엔티티 데코레이터의 문자열 리터럴(메타데이터)
  // 에서만 온다 — 외부 입력을 넘기는 용도로 쓰지 말 것.

  /** 선언의 부분 조건을 임시 테이블에 실제로 걸어 Postgres 가 정규화한 형태로 돌려준다. */
  async function normalizedPredicate(
    table: string,
    columns: string[],
    where: string,
  ): Promise<{ ok: true; value: string } | { ok: false; error: string }> {
    return attempt(async () => {
      const probe = await probeTable(table);
      const cols = columns.map((c) => db.escapeIdentifier(c)).join(', ');
      await db.query(
        `CREATE INDEX ${probe}_idx ON ${probe} (${cols}) WHERE ${where}`,
      );
      const { rows } = await db.query<{ pred: string }>(
        `SELECT pg_get_expr(ix.indpred, ix.indrelid) AS pred
           FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid
          WHERE i.relname = $1`,
        [`${probe}_idx`],
      );
      return rows[0].pred;
    });
  }

  /** 선언의 CHECK 식을 임시 테이블에 실제로 걸어 Postgres 가 정규화한 정의를 돌려준다. */
  async function normalizedCheck(
    table: string,
    expression: string,
  ): Promise<{ ok: true; value: string } | { ok: false; error: string }> {
    return attempt(async () => {
      const probe = await probeTable(table);
      await db.query(
        `ALTER TABLE ${probe} ADD CONSTRAINT ${probe}_chk CHECK (${expression})`,
      );
      const { rows } = await db.query<{ def: string }>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid = $1::regclass AND conname = $2`,
        [probe, `${probe}_chk`],
      );
      return rows[0].def;
    });
  }

  function sameColumns(
    a: ReadonlyArray<string | null>,
    b: ReadonlyArray<string>,
  ): boolean {
    // `pg` 는 `name[]` 을 배열로 풀지 않고 문자열로 돌려준다 — 쿼리가 `attname::text` 캐스트를 잃으면 모든 선언이
    // «없다» 로 떨어진다. 그 실패가 엔티티 결함처럼 보이지 않도록 여기서 크게 멈춘다.
    if (!Array.isArray(a)) {
      throw new Error(
        `카탈로그 컬럼 목록이 배열이 아니다(${typeof a}) — 쿼리의 attname::text 캐스트를 확인`,
      );
    }
    return a.length === b.length && a.every((c, i) => c === b[i]);
  }

  /**
   * 범위 컬럼 — 복합 FK `(참조, 범위) → (id, 범위)` 의 둘째 컬럼으로 인정하는 이름. 자식과 부모가 같은 이름으로 가진다.
   * 엔티티는 단일 컬럼 `@ManyToOne` 을 두고 DB 는 복합 FK 를 둔다(V141~V146). 엔티티에 복합 `@JoinColumn` 을 선언하면 TypeORM 이
   * 관계 값으로 범위 컬럼을 덮어쓰고, 관계를 비울 때 범위 컬럼까지 NULL 로 보낸다(2026-10-05 프로브).
   * 근거: [데이터 모델 개요 「워크스페이스 범위 참조를 복합 FK 로도 막는다」](CLE-PLAT-DATA#워크스페이스-범위-참조를-복합-fk-로도-막는다)
   */
  const SCOPE_COLUMNS: ReadonlySet<string> = new Set([
    'workspace_id',
    'workflow_id',
  ]);

  type RelationColumns = Pick<
    ForeignKeyDecl,
    'columnNames' | 'referencedColumnNames'
  >;

  /** 관계 선언과 같은 참조인가. 컬럼이 같거나, 단일 컬럼 선언의 뒤에 같은 범위 컬럼을 하나씩 덧붙인 복합 FK 면 같다. */
  function sameRelationColumns(
    r: Pick<DbForeignKey, 'cols' | 'refcols'>,
    fk: RelationColumns,
  ): boolean {
    if (
      sameColumns(r.cols, fk.columnNames) &&
      sameColumns(r.refcols, fk.referencedColumnNames)
    ) {
      return true;
    }
    // 범위 컬럼을 덧붙인 모양으로 인정하는 것은 단일 컬럼 선언뿐이다
    if (fk.columnNames.length !== 1 || r.cols.length !== 2) return false;
    const [childColumn, childScope] = r.cols;
    const [parentColumn, parentScope] = r.refcols;
    return (
      childColumn === fk.columnNames[0] &&
      parentColumn === fk.referencedColumnNames[0] &&
      SCOPE_COLUMNS.has(childScope) &&
      childScope === parentScope
    );
  }

  /**
   * 범위 컬럼을 덧붙인 복합 FK 의 SET NULL 은 참조 컬럼만 비워야 한다(`ON DELETE SET NULL (참조 컬럼)`). 범위 컬럼은 NOT NULL 이라
   * 둘 다 비우면 부모 삭제가 실패한다. 선언 그대로의 FK 는 이 조건과 상관없다.
   */
  function scopedSetNullKeepsScope(
    r: Pick<DbForeignKey, 'cols' | 'del' | 'setnull'>,
    fk: RelationColumns,
  ): boolean {
    if (fk.columnNames.length !== 1 || r.cols.length !== 2 || r.del !== 'n') {
      return true;
    }
    return sameColumns(r.setnull, [r.cols[0]]);
  }

  it('정규화 비교가 표기 차이는 같다고, 컬럼 이름이 된 식은 만들 수 없다고 판정한다 (판별력 대조군)', async () => {
    await inRolledBackTx(async () => {
      const real = await db.query<{ def: string }>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid = 'public.edge'::regclass AND conname = 'chk_no_self_loop'`,
      );
      expect(real.rows).toHaveLength(1);

      // 저장된 정의는 Postgres 가 `<>` 로 정규화한 문자열이다(V001 원문은 `!=`). 선언 문자열 그대로는
      // 그것과 다르지만, 임시 테이블에서 같은 정규화를 거치면 같아진다 — 문자열 비교였다면 여기서 갈렸다.
      const spelledDifferently = await normalizedCheck(
        'edge',
        'source_node_id != target_node_id',
      );
      expect(spelledDifferently).toEqual({ ok: true, value: real.rows[0].def });

      // 식 전체를 큰따옴표로 감싸면 SQL 로는 그런 이름의 컬럼이다 — 만들 수 없다.
      const quoted = await normalizedCheck(
        'edge',
        '"source_node_id != target_node_id"',
      );
      expect(quoted.ok).toBe(false);
      expect(quoted).toMatchObject({
        error: expect.stringMatching(/does not exist/),
      });

      // `IN (…)` 은 V095 의 부분 조건과 같은 정규형이 된다.
      const inList = await normalizedPredicate(
        'node_execution',
        ['execution_id', 'status'],
        "status IN ('waiting_for_input', 'running')",
      );
      const v095 = (await realIndexes('node_execution')).find(
        (i) => i.name === 'idx_node_execution_exec_status_active',
      );
      expect(v095).toBeDefined();
      expect(inList).toEqual({ ok: true, value: v095?.pred });
    });
  });

  it('@Index · @Unique · unique: true — 같은 테이블에 같은 컬럼 순서 · 유일성 · 부분 조건 · (적었으면) 이름의 인덱스가 있다', async () => {
    const problems: string[] = [];
    let checked = 0;
    await inRolledBackTx(async () => {
      for (const meta of ds.entityMetadatas) {
        const table = meta.tableName;
        const real = await realIndexes(table);
        for (const idx of meta.indices) {
          checked += 1;
          const cols = idx.columns.map((c) => c.databaseName);
          const label = describeIndexDecl(meta, idx, cols);
          let pred: string | null = null;
          if (idx.where) {
            const normalized = await normalizedPredicate(
              table,
              cols,
              idx.where,
            );
            if (!normalized.ok) {
              problems.push(
                `${label} — 부분 조건을 만들 수 없다: ${normalized.error}`,
              );
              continue;
            }
            pred = normalized.value;
          }
          const matches = real.filter(
            (r) =>
              sameColumns(r.cols, cols) &&
              r.uniq === idx.isUnique &&
              r.pred === pred,
          );
          const others = real.map(describeDbIndex).join(' · ');
          reportMatch(
            problems,
            label,
            matches,
            idx.givenName,
            `같은 인덱스가 없다. 같은 테이블: ${others}`,
          );
        }
        for (const uq of meta.uniques) {
          checked += 1;
          const cols = uq.columns.map((c) => c.databaseName);
          const label = `${meta.name} @Unique(${nameOrNone(uq.givenName)}) ${table} (${cols.join(', ')})`;
          const matches = real.filter(
            (r) => sameColumns(r.cols, cols) && r.uniq && r.pred === null,
          );
          reportMatch(
            problems,
            label,
            matches,
            uq.givenName,
            '같은 컬럼의 전체 UNIQUE 가 없다',
          );
        }
      }
    });
    expect(checked).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  it('@Check — 같은 테이블에 Postgres 가 정규화한 정의가 같은 CHECK 가 있다', async () => {
    const problems: string[] = [];
    let checked = 0;
    await inRolledBackTx(async () => {
      for (const meta of ds.entityMetadatas) {
        for (const chk of meta.checks) {
          checked += 1;
          const table = meta.tableName;
          const label = `${meta.name} @Check(${nameOrNone(chk.givenName)}) ${table} ${chk.expression}`;
          const normalized = await normalizedCheck(table, chk.expression);
          if (!normalized.ok) {
            problems.push(`${label} — 식을 만들 수 없다: ${normalized.error}`);
            continue;
          }
          const { rows } = await db.query<{ name: string; def: string }>(
            `SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
              WHERE conrelid = $1::regclass AND contype = 'c'`,
            [qualified(table)],
          );
          const matches = rows.filter((r) => r.def === normalized.value);
          const others = rows.map((r) => `${r.name} ${r.def}`).join(' · ');
          reportMatch(
            problems,
            label,
            matches,
            chk.givenName,
            `같은 CHECK 가 없다. 같은 테이블: ${others}`,
          );
        }
      }
    });
    expect(checked).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  it('관계 FK 대조 — 선언 그대로이거나 선두가 같고 같은 범위 컬럼을 덧붙인 복합 FK 만 같다고 보고, 그 SET NULL 은 참조 컬럼만 비워야 한다 (판별력 대조군)', () => {
    const decl: RelationColumns = {
      columnNames: ['workflow_id'],
      referencedColumnNames: ['id'],
    };
    const containerDecl: RelationColumns = {
      columnNames: ['container_id'],
      referencedColumnNames: ['id'],
    };
    // 두 컬럼 관계 선언(지금 엔티티에는 없다)에는 범위 컬럼을 덧붙인 모양을 인정하지 않는다
    const twoColumnDecl: RelationColumns = {
      columnNames: ['workflow_id', 'node_id'],
      referencedColumnNames: ['id', 'node_id'],
    };
    const cases: ReadonlyArray<{
      label: string;
      on: RelationColumns;
      cols: string[];
      refcols: string[];
      same: boolean;
    }> = [
      {
        label: '선언 그대로',
        on: decl,
        cols: ['workflow_id'],
        refcols: ['id'],
        same: true,
      },
      {
        label: '워크스페이스 범위',
        on: decl,
        cols: ['workflow_id', 'workspace_id'],
        refcols: ['id', 'workspace_id'],
        same: true,
      },
      {
        label: '워크플로우 범위',
        on: containerDecl,
        cols: ['container_id', 'workflow_id'],
        refcols: ['id', 'workflow_id'],
        same: true,
      },
      {
        label: '범위 컬럼이 아니다',
        on: decl,
        cols: ['workflow_id', 'created_by'],
        refcols: ['id', 'created_by'],
        same: false,
      },
      {
        label: '자식 · 부모의 범위 컬럼이 다르다',
        on: decl,
        cols: ['workflow_id', 'workspace_id'],
        refcols: ['id', 'workflow_id'],
        same: false,
      },
      {
        label: '선두가 다르다',
        on: decl,
        cols: ['folder_id', 'workspace_id'],
        refcols: ['id', 'workspace_id'],
        same: false,
      },
      {
        label: '순서가 다르다',
        on: decl,
        cols: ['workspace_id', 'workflow_id'],
        refcols: ['workspace_id', 'id'],
        same: false,
      },
      {
        label: '참조 컬럼이 다르다',
        on: decl,
        cols: ['workflow_id', 'workspace_id'],
        refcols: ['name', 'workspace_id'],
        same: false,
      },
      {
        label: '컬럼이 셋이다',
        on: decl,
        cols: ['workflow_id', 'workspace_id', 'workflow_id'],
        refcols: ['id', 'workspace_id', 'workflow_id'],
        same: false,
      },
      {
        label: '두 컬럼 선언의 둘째 컬럼을 범위 컬럼으로 바꿨다',
        on: twoColumnDecl,
        cols: ['workflow_id', 'workspace_id'],
        refcols: ['id', 'workspace_id'],
        same: false,
      },
    ];
    expect(
      cases.map(({ label, on, cols, refcols }) => [
        label,
        sameRelationColumns({ cols, refcols }, on),
      ]),
    ).toEqual(cases.map(({ label, same }) => [label, same]));

    const scoped = ['workflow_id', 'workspace_id'];
    const setNullCases: ReadonlyArray<[string, string, string[], boolean]> = [
      ['참조 컬럼만 비운다', 'n', ['workflow_id'], true],
      ['컬럼 목록이 없다(둘 다 비운다)', 'n', [], false],
      ['범위 컬럼까지 비운다', 'n', ['workflow_id', 'workspace_id'], false],
      ['CASCADE 는 상관없다', 'c', [], true],
    ];
    expect(
      setNullCases.map(([label, del, setnull]) => [
        label,
        scopedSetNullKeepsScope({ cols: scoped, del, setnull }, decl),
      ]),
    ).toEqual(setNullCases.map(([label, , , ok]) => [label, ok]));
    // 선언 그대로의 FK 는 SET NULL 컬럼 목록을 보지 않는다
    expect(
      scopedSetNullKeepsScope(
        { cols: ['workflow_id'], del: 'n', setnull: [] },
        decl,
      ),
    ).toBe(true);
  });

  it('관계 FK — 같은 컬럼 · 참조 테이블 · 참조 컬럼의 FK(또는 범위 컬럼을 덧붙인 복합 FK)가 있고 ON DELETE · ON UPDATE 가 같다', async () => {
    const problems: string[] = [];
    let checked = 0;
    // 카탈로그를 읽기만 하므로 트랜잭션으로 감싸지 않는다 — 위 셋은 임시 테이블을 만들어 ROLLBACK 이 필요했다.
    for (const meta of ds.entityMetadatas) {
      const { rows } = await db.query<DbForeignKey>(
        `SELECT c.conname AS name,
                (SELECT relname FROM pg_class WHERE oid = c.confrelid) AS reftbl,
                c.confdeltype AS del,
                c.confupdtype AS upd,
                ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
                        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum ORDER BY k.ord) AS cols,
                ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
                        JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum ORDER BY k.ord) AS refcols,
                ARRAY(SELECT a.attname::text FROM unnest(coalesce(c.confdelsetcols, '{}'::int2[])) AS k(attnum)
                        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS setnull
           FROM pg_constraint c
          WHERE c.conrelid = $1::regclass AND c.contype = 'f'`,
        [qualified(meta.tableName)],
      );
      for (const fk of meta.foreignKeys) {
        checked += 1;
        const label = describeForeignKeyDecl(meta, fk);
        const same = rows.filter(
          (r) =>
            sameRelationColumns(r, fk) && r.reftbl === fk.referencedTablePath,
        );
        if (same.length === 0) {
          problems.push(`${label} — 같은 FK 가 없다`);
          continue;
        }
        const exact = same.filter(
          (r) =>
            FK_ACTION[r.del] === (fk.onDelete ?? 'NO ACTION') &&
            FK_ACTION[r.upd] === (fk.onUpdate ?? 'NO ACTION') &&
            scopedSetNullKeepsScope(r, fk),
        );
        if (exact.length === 0) {
          const actual = same.map(describeDbForeignKey).join(' · ');
          problems.push(`${label} — 동작이 다르다. 실제: ${actual}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  });

  it('컬럼 층 패턴 — 비교기가 실제로 낸 문장을 잡고, 인덱스 · 제약 · 주석 문은 흘려보낸다 (판별력 대조군)', () => {
    expect(
      COLUMN_LEVEL_SAMPLES.caught.filter((q) => !isColumnLevel(q)),
    ).toEqual([]);
    expect(COLUMN_LEVEL_SAMPLES.ignored.filter(isColumnLevel)).toEqual([]);
    // 다섯 패턴이 **각각** 적어도 한 표본을 잡는다 — 한 패턴이 깨져도 다른 패턴이 같은 문을 잡아 가려지지 않게.
    expect(
      COLUMN_LEVEL.filter(
        (rx) => !COLUMN_LEVEL_SAMPLES.caught.some((q) => rx.test(q)),
      ).map(String),
    ).toEqual([]);
  });

  it('컬럼 — TypeORM 스키마 비교기가 컬럼 정의 변경을 내지 않는다 (선언을 생략한 컬럼만 예외)', async () => {
    // `log()` 는 카탈로그를 읽은 뒤 SQL 기록 모드(`enableSqlMemory`)로 DDL 을 모으기만 한다 — DB 를 바꾸지 않는다.
    // 그 전제는 공개 계약이 아니라 TypeORM 소스로 확인한 것이다. 그래서 두 겹으로 지킨다:
    //   (1) 예방 — 비교기는 **읽기 전용 세션**(`default_transaction_read_only=on`)으로만 연결한다. 전제가 깨져 DDL 을
    //       실행하려 하면 Postgres 가 거부하고 이 테스트가 실패한다 — 공유 e2e DB 는 바뀌지 않는다. `log()` 는 자기
    //       커넥션을 쓰므로 트랜잭션으로 감쌀 수 없어 세션 속성으로 막는다.
    //   (2) 탐지 — 호출 전후 카탈로그(컬럼 정의 · enum 타입)가 같은지 직접 본다.
    const catalog = async (): Promise<unknown> =>
      (
        await db.query(
          `SELECT
             (SELECT md5(string_agg(format('%s.%s:%s:%s:%s', table_name, column_name, udt_name, is_nullable,
                                           coalesce(column_default, '')), ',' ORDER BY table_name, column_name))
                FROM information_schema.columns WHERE table_schema = 'public') AS columns,
             (SELECT md5(string_agg(typname, ',' ORDER BY typname)) FROM pg_type WHERE typtype = 'e') AS enums`,
        )
      ).rows[0];
    const before = await catalog();
    const readOnly = new DataSource(readOnlyDataSourceOptions());
    // 비교기가 «실행했을» DDL 의 기록(SQL memory) — 실행하지 않고 모으기만 한 것이다.
    let sqlMemory: SqlInMemory;
    try {
      await readOnly.initialize();
      sqlMemory = await readOnly.driver.createSchemaBuilder().log();
    } finally {
      if (readOnly.isInitialized) await readOnly.destroy();
    }
    expect(await catalog()).toEqual(before);
    const columnLevel = sqlMemory.upQueries
      .map((q) => q.query.replace(/\s+/g, ' ').trim())
      .filter(isColumnLevel);
    expect(columnLevel.filter((q) => !UNDECLARED_COLUMNS.has(q))).toEqual([]);
    // 예외 목록이 낡지 않았다 — 목록의 문이 실제로 나와야 한다(누가 선언하면 예외가 필요 없어졌다고 실패한다).
    // 이 단언이 비교기가 실제로 돌았다는 증거도 된다.
    expect(
      [...UNDECLARED_COLUMNS.keys()].filter((q) => !columnLevel.includes(q)),
    ).toEqual([]);
  });

  /**
   * 위 테스트의 **예방 계층이 살아 있는가**. 위 테스트는 호출 전후 카탈로그를 대조할 뿐이라, 읽기 전용 옵션이 빠져도 비교기가 DDL 을
   * 실행하지 않는 한 GREEN 이다. 같은 헬퍼로 연결해 `CREATE` 를 시도한다 — Postgres 는 읽기 전용 트랜잭션에서 임시 테이블의 `CREATE`
   * 도 거부한다(만에 하나 성공해도 임시 테이블이라 세션과 함께 사라진다).
   */
  it('비교기 연결은 읽기 전용이다 — DDL 을 거부한다', async () => {
    const readOnly = new DataSource(readOnlyDataSourceOptions());
    try {
      await readOnly.initialize();
      await expect(
        readOnly.query(
          'CREATE TEMP TABLE entity_schema_read_only_probe (x int)',
        ),
      ).rejects.toThrow(/read-only transaction/);
    } finally {
      if (readOnly.isInitialized) await readOnly.destroy();
    }
  });

  /**
   * 컬럼 층 정정(#1358)이 DB 기본값에 맞춰 새로 선언한 `default` 둘 — 값을 생략하고 `save` 하면 TypeORM 이 그 컬럼을 RETURNING 으로
   * 돌려받아 엔티티에 채운다. 선언을 지우면 비교기는 `DROP DEFAULT` 로 알아채지만, 돌려받는 동작이 사라지는 것은 따로 본다
   * (`spec/1-data-model.md` §2.16 · §2.20). 부모 행을 만들고 전부 ROLLBACK 한다.
   */
  it('선언한 DB 기본값은 값을 생략한 insert 뒤 엔티티로 돌아온다 — model_config.kind · workflow_assistant_session.last_interaction_at', async () => {
    const qr = ds.createQueryRunner();
    try {
      await qr.connect();
      await qr.startTransaction();
      const [user] = (await qr.query(
        `INSERT INTO "user" (email, name) VALUES ($1, 'default-probe') RETURNING id`,
        [`default-probe-${Date.now()}-${Math.random()}@example.com`],
      )) as Array<{ id: string }>;
      const [workspace] = (await qr.query(
        `INSERT INTO workspace (name, owner_id, slug, type) VALUES ('default-probe', $1, $2, 'team') RETURNING id`,
        [user.id, `default-probe-${user.id}`],
      )) as Array<{ id: string }>;
      const [workflow] = (await qr.query(
        `INSERT INTO workflow (workspace_id, name, created_by) VALUES ($1, 'default-probe', $2) RETURNING id`,
        [workspace.id, user.id],
      )) as Array<{ id: string }>;

      const config = await qr.manager.save(
        qr.manager.create(ModelConfig, {
          workspaceId: workspace.id,
          provider: 'openai',
          name: 'default-probe',
          defaultModel: 'probe-model',
        }),
      );
      expect(config.kind).toBe('chat');

      const session = await qr.manager.save(
        qr.manager.create(WorkflowAssistantSession, {
          workspaceId: workspace.id,
          workflowId: workflow.id,
          userId: user.id,
        }),
      );
      // 트랜잭션 안의 `now()` 는 트랜잭션 시작 시각이다 — DB 가 채운 값이면 정확히 같다.
      const [{ now }] = (await qr.query('SELECT now() AS now')) as Array<{
        now: Date;
      }>;
      expect(session.lastInteractionAt).toBeInstanceOf(Date);
      expect(session.lastInteractionAt.getTime()).toBe(now.getTime());
    } finally {
      // 롤백이 실패해도 연결은 풀에 돌려준다 — 새면 뒤 테스트들의 풀 여유를 갉아먹는다.
      try {
        if (qr.isTransactionActive) await qr.rollbackTransaction();
      } finally {
        await qr.release();
      }
    }
  });
});
