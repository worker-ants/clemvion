import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, type Repository } from 'typeorm';
import { isUuidShaped } from '../../../common/utils/uuid';
import { Integration } from '../../integrations/entities/integration.entity';
import { isUnreadableCredentials } from '../../integrations/services/credentials-transformer';
import type {
  SopLlmCallRecordEvent,
  SopLlmModelChoice,
} from '../llm/sop-llm.adapter';
import { SopLlmAdapterFactory } from '../llm/sop-llm.adapter.factory';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { ProcedureBookVersion } from '../procedure-books/entities/procedure-book-version.entity';
import { ProcedureBookPortFactory } from '../procedure-books/procedure-book-port';
import {
  runTurn,
  type SopClock,
  type SopConnections,
  type SopRunnerPorts,
  type SopRunnerState,
  type SopTracePort,
  type SopTurnContext,
  type SopTurnInput,
  type SopTurnResult,
} from '../runner';
import { SopToolExecutor } from '../tool/sop-tool-executor';
import { SopEmbeddingAdapter } from './sop-embedding.adapter';

/** 노드 설정 연결 맵의 서비스 유형 */
export type SopNodeConnectionKey = 'http' | 'cafe24' | 'makeshop';

const SOP_NODE_CONNECTION_KEYS: readonly SopNodeConnectionKey[] = [
  'http',
  'cafe24',
  'makeshop',
];

/** `SOP_CONNECTION_MISSING` 의 `details.cause` */
export type SopConnectionMissingCause =
  'not_set' | 'not_found' | 'type_mismatch' | 'base_url_missing';

/** 첫 진입 · 턴마다의 절차집 · 연결 확인이 실패한 이유. 노드가 에러 코드로 옮긴다. */
export type SopNodeCheckFailure =
  | { code: 'SOP_BOOK_NOT_FOUND' }
  | { code: 'SOP_BOOK_NOT_APPROVED' }
  | {
      code: 'SOP_CONNECTION_MISSING';
      service: string;
      cause: SopConnectionMissingCause;
    };

export type SopNodeCheckResult =
  | {
      ok: true;
      /** 턴 맥락에 넣을 연결 맵 */
      connections: SopConnections;
      /** 확인에 쓴 최신 승인 버전 번호 */
      version: number;
    }
  | { ok: false; failure: SopNodeCheckFailure };

export interface SopNodeCheckRequest {
  workspaceId: string;
  procedureBookId: string | null | undefined;
  /** 노드 설정의 연결 맵. 서비스 유형마다 통합 ID 다. */
  connections:
    | Partial<Record<SopNodeConnectionKey, string | null | undefined>>
    | null
    | undefined;
}

export interface SopNodeTurnRequest {
  procedureBookId: string;
  state: SopRunnerState;
  input: SopTurnInput;
  ctx: SopTurnContext;
  /** 판단용과 응답 작성용 모델. 응답 작성용이 null 이면 판단용을 쓴다. */
  models: { judgment: SopLlmModelChoice; reply: SopLlmModelChoice | null };
  /** chat 시도마다 요청 · 응답 기록을 받는다. 노드가 그 턴 `turnDebug` 항목에 싣는다. */
  onCallRecord?: (event: SopLlmCallRecordEvent) => void;
  trace?: SopTracePort;
}

/** SOP 에이전트 노드 핸들러가 쓰는 런타임 표면. 핸들러 단위 테스트는 가짜를 넣는다. */
export interface SopNodeRuntimePort {
  check(request: SopNodeCheckRequest): Promise<SopNodeCheckResult>;
  runTurn(request: SopNodeTurnRequest): Promise<SopTurnResult>;
}

/** `runTurn` 과 같은 모양의 함수. 런타임 테스트가 가짜 runner 를 넣는다. */
export type SopRunTurnFn = typeof runTurn;
export const SOP_RUN_TURN = Symbol('SOP_RUN_TURN');

const SYSTEM_CLOCK: SopClock = {
  now: () => new Date(),
  monotonicMs: () => performance.now(),
};

/**
 * SOP 에이전트 노드 런타임. 노드 핸들러가 첫 진입과 턴마다 절차집 · 연결을 확인하고, runner 포트(LLM · 도구 · 승인 버전 ·
 * 임베딩 · 시계)를 만들어 턴 하나를 돌린다([실행과 확인 카드](CLE-NODE-SOP-EXEC)).
 *
 * - 확인은 [첫 진입](CLE-NODE-SOP-EXEC#첫-진입)의 순서를 따른다. 절차집 → 승인 버전 → 최신 승인 버전 `services` 의 연결.
 * - 연결 맵은 턴마다 다시 읽는다. Cafe24 연결에는 평문 `mall_id` 열을 `mallId` 로 더하고 자격 증명은 풀지 않는다. HTTP 연결의
 *   기준 URL 확인만 그 통합 하나의 자격 증명을 읽는다.
 */
@Injectable()
export class SopNodeRuntime implements SopNodeRuntimePort {
  private readonly runner: SopRunTurnFn;

  constructor(
    @InjectRepository(ProcedureBook)
    private readonly books: Repository<ProcedureBook>,
    @InjectRepository(ProcedureBookVersion)
    private readonly versions: Repository<ProcedureBookVersion>,
    @InjectRepository(Integration)
    private readonly integrations: Repository<Integration>,
    private readonly bookPorts: ProcedureBookPortFactory,
    private readonly tools: SopToolExecutor,
    private readonly llm: SopLlmAdapterFactory,
    private readonly embedding: SopEmbeddingAdapter,
    @Optional() @Inject(SOP_RUN_TURN) runner?: SopRunTurnFn,
  ) {
    this.runner = runner ?? runTurn;
  }

  async check(request: SopNodeCheckRequest): Promise<SopNodeCheckResult> {
    const bookId = request.procedureBookId;
    if (!bookId || !isUuidShaped(bookId)) {
      return { ok: false, failure: { code: 'SOP_BOOK_NOT_FOUND' } };
    }
    const book = await this.books.findOne({
      where: { id: bookId, workspaceId: request.workspaceId },
      select: { id: true },
    });
    if (!book) return { ok: false, failure: { code: 'SOP_BOOK_NOT_FOUND' } };
    const latest = await this.versions.findOne({
      where: { procedureBookId: bookId },
      order: { version: 'DESC' },
      select: { id: true, version: true, services: true },
    });
    if (!latest) {
      return { ok: false, failure: { code: 'SOP_BOOK_NOT_APPROVED' } };
    }
    const configured = configuredConnections(request.connections);
    const rows = await this.readIntegrations(
      request.workspaceId,
      Object.values(configured),
    );
    for (const service of latest.services ?? []) {
      const failure = await this.checkService(
        service,
        configured,
        rows,
        request.workspaceId,
      );
      if (failure) return { ok: false, failure };
    }
    return {
      ok: true,
      connections: buildConnections(configured, rows),
      version: latest.version,
    };
  }

  runTurn(request: SopNodeTurnRequest): Promise<SopTurnResult> {
    const ports: SopRunnerPorts = {
      llm: this.llm.create({
        judgment: request.models.judgment,
        reply: request.models.reply,
        ...(request.onCallRecord ? { onCallRecord: request.onCallRecord } : {}),
      }),
      tools: this.tools,
      book: this.bookPorts.forBook(
        request.ctx.workspaceId,
        request.procedureBookId,
      ),
      embedding: this.embedding,
      ...(request.trace ? { trace: request.trace } : {}),
      clock: SYSTEM_CLOCK,
    };
    return this.runner(request.state, request.input, request.ctx, ports);
  }

  /** 연결 행의 ID · 유형 · `mall_id` 만 읽는다. 자격 증명 열은 읽지 않는다. */
  private async readIntegrations(
    workspaceId: string,
    ids: string[],
  ): Promise<Map<string, IntegrationHead>> {
    if (ids.length === 0) return new Map();
    const rows = await this.integrations.find({
      where: { id: In([...new Set(ids)]), workspaceId },
      select: { id: true, serviceType: true, mallId: true },
    });
    return new Map(
      rows.map((row) => [
        row.id,
        { serviceType: row.serviceType, mallId: row.mallId ?? null },
      ]),
    );
  }

  private async checkService(
    service: string,
    configured: Partial<Record<SopNodeConnectionKey, string>>,
    rows: Map<string, IntegrationHead>,
    workspaceId: string,
  ): Promise<SopNodeCheckFailure | null> {
    const id = isConnectionKey(service) ? configured[service] : undefined;
    if (!id) return missing(service, 'not_set');
    const row = rows.get(id);
    if (!row) return missing(service, 'not_found');
    if (row.serviceType !== service) return missing(service, 'type_mismatch');
    if (service === 'http' && !(await this.hasBaseUrl(id, workspaceId))) {
      return missing(service, 'base_url_missing');
    }
    return null;
  }

  /**
   * HTTP 통합에 기준 URL(`base_url`)이 있는가. 자격 증명은 엔티티로 읽어야 복호화되고 기준 URL 이 그 안에 있다.
   * 복호화하지 못한 자격 증명은 재인증 표시로 드러나므로 기준 URL 이 없다고 단정하지 않는다(저장 검증과 같다).
   */
  private async hasBaseUrl(id: string, workspaceId: string): Promise<boolean> {
    const row = await this.integrations.findOne({
      where: { id, workspaceId },
      select: { id: true, credentials: true },
    });
    if (!row) return false;
    if (isUnreadableCredentials(row.credentials)) return true;
    const baseUrl = (row.credentials ?? {}).base_url;
    return typeof baseUrl === 'string' && baseUrl.trim() !== '';
  }
}

interface IntegrationHead {
  serviceType: string;
  mallId: string | null;
}

function isConnectionKey(value: string): value is SopNodeConnectionKey {
  return (SOP_NODE_CONNECTION_KEYS as readonly string[]).includes(value);
}

function missing(
  service: string,
  cause: SopConnectionMissingCause,
): SopNodeCheckFailure {
  return { code: 'SOP_CONNECTION_MISSING', service, cause };
}

/** 노드 설정의 연결 맵에서 UUID 모양의 통합 ID 만 남긴다. 빈 값과 표현식은 설정하지 않은 것으로 본다. */
function configuredConnections(
  connections: SopNodeCheckRequest['connections'],
): Partial<Record<SopNodeConnectionKey, string>> {
  const out: Partial<Record<SopNodeConnectionKey, string>> = {};
  if (!connections) return out;
  for (const key of SOP_NODE_CONNECTION_KEYS) {
    const id = connections[key];
    if (typeof id === 'string' && isUuidShaped(id)) out[key] = id;
  }
  return out;
}

/**
 * 턴 맥락의 연결 맵. 설정한 서비스 유형마다 `{ integrationId, fromExpression: false }` 다. 연결 필드는 리터럴만 받으므로
 * `fromExpression` 은 늘 false 다. Cafe24 연결 행의 `mall_id` 가 비지 않았으면 `mallId` 로 더한다.
 */
function buildConnections(
  configured: Partial<Record<SopNodeConnectionKey, string>>,
  rows: Map<string, IntegrationHead>,
): SopConnections {
  const out: SopConnections = {};
  for (const key of SOP_NODE_CONNECTION_KEYS) {
    const integrationId = configured[key];
    if (!integrationId) continue;
    const mallId = rows.get(integrationId)?.mallId;
    out[key] = {
      integrationId,
      fromExpression: false,
      ...(key === 'cafe24' && typeof mallId === 'string' && mallId !== ''
        ? { mallId }
        : {}),
    };
  }
  return out;
}
