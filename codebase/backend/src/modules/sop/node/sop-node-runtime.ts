import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, type Repository } from 'typeorm';
import { isUuidShaped } from '../../../common/utils/uuid';
import { Integration } from '../../integrations/entities/integration.entity';
import { isUnreadableCredentials } from '../../integrations/services/credentials-transformer';
import { CallableWorkflowQuery } from '../../workflows/callable-workflow.query';
import { procedureBookWorkflowLabels } from '../book';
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
  type SopRunnerPorts,
  type SopRunnerState,
  type SopTracePort,
  type SopTurnContext,
  type SopTurnInput,
  type SopTurnResult,
} from '../runner';
import {
  SOP_CONNECTION_SERVICES,
  type SopConnections,
  type SopConnectionService,
} from '../sop-connections';
import { SopToolExecutor } from '../tool/sop-tool-executor';
import type { SopWorkflowRunner } from '../tool/sop-workflow-runner.port';
import { SopEmbeddingAdapter } from './sop-embedding.adapter';

/** `SOP_CONNECTION_MISSING` 의 `details.cause` */
export type SopConnectionMissingCause =
  'not_set' | 'not_found' | 'type_mismatch' | 'base_url_missing';

/** `SOP_WORKFLOW_MISSING` 의 `details.cause`. 지워진 것과 다른 워크스페이스의 것은 둘 다 `not_found` 다. */
export type SopWorkflowMissingCause = 'not_set' | 'not_found';

/** 첫 진입 · 턴마다의 절차집 · 연결 · 워크플로우 확인이 실패한 이유. 노드가 에러 코드로 옮긴다. */
export type SopNodeCheckFailure =
  | { code: 'SOP_BOOK_NOT_FOUND' }
  | { code: 'SOP_BOOK_NOT_APPROVED' }
  | {
      code: 'SOP_CONNECTION_MISSING';
      service: string;
      cause: SopConnectionMissingCause;
    }
  | {
      code: 'SOP_WORKFLOW_MISSING';
      /** 절차집이 정한 이름표 */
      workflow: string;
      cause: SopWorkflowMissingCause;
    };

export type SopNodeCheckResult =
  | {
      ok: true;
      /** 턴 맥락에 넣을 연결 맵 */
      connections: SopConnections;
      /** 턴 맥락에 넣을 워크플로우 맵. 최신 승인 버전에 나오는 이름표만 있다. */
      workflows: Record<string, string>;
      /** 확인에 쓴 최신 승인 버전 번호 */
      version: number;
    }
  | { ok: false; failure: SopNodeCheckFailure };

export interface SopNodeCheckRequest {
  workspaceId: string;
  procedureBookId: string | null | undefined;
  /** 노드 설정의 연결 맵. 서비스 유형마다 통합 ID 다. */
  connections:
    | Partial<Record<SopConnectionService, string | null | undefined>>
    | null
    | undefined;
  /** 노드 설정의 워크플로우 맵. 이름표마다 워크플로우 ID 다. */
  workflows:
    Readonly<Record<string, string | null | undefined>> | null | undefined;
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
  /** 워크플로우 바인딩의 자식 실행을 만드는 함수. 없으면 워크플로우 바인딩을 부르지 못한다. */
  workflowRunner: SopWorkflowRunner | undefined;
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
 * SOP 에이전트 노드 런타임. 노드 핸들러가 첫 진입과 턴마다 절차집 · 연결 · 워크플로우를 확인하고, runner 포트(LLM · 도구 · 승인 버전 ·
 * 임베딩 · 시계)를 만들어 턴 하나를 돌린다([SOP 에이전트 노드 — 실행](CLE-NODE-SOP-EXEC)).
 *
 * - 확인은 [첫 진입](CLE-NODE-SOP-EXEC#첫-진입)의 순서를 따른다. 절차집 → 승인 버전 → 최신 승인 버전 `services` 의 연결 → 그 버전에
 *   나오는 이름표의 워크플로우.
 * - 연결 맵은 턴마다 다시 읽는다. Cafe24 연결에는 평문 `mall_id` 열을 `mallId` 로 더하고 자격 증명은 풀지 않는다. HTTP 연결의
 *   기준 URL 확인만 그 통합 하나의 자격 증명을 읽는다.
 * - 자식 실행을 만드는 함수는 엔진에 있다. 주입하면 모듈이 순환하므로 턴마다 받아 도구 호출에 붙인다.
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
    private readonly workflows: CallableWorkflowQuery,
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
    const workflows = await this.checkWorkflows(
      request,
      bookId,
      latest.version,
    );
    if (!workflows.ok) return workflows;
    return {
      ok: true,
      connections: buildConnections(configured, rows),
      workflows: workflows.chosen,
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
      tools: {
        call: (call) => this.tools.call(call, request.workflowRunner),
        principalRoles: (principal) => this.tools.principalRoles(principal),
      },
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

  /**
   * 이 버전에 나오는 이름표마다 고른 워크플로우가 이 워크스페이스에 있는지 본다. 이름표는 버전 ID 로 캐시하는 절차집 포트에서
   * 읽는다. 입력 대기 노드와 파라미터는 그 계약을 부를 때 실행기가 본다(CLE-NODE-SOP-WF 「실행할 때의 확인」).
   */
  private async checkWorkflows(
    request: SopNodeCheckRequest,
    bookId: string,
    version: number,
  ): Promise<
    | { ok: true; chosen: Record<string, string> }
    | { ok: false; failure: SopNodeCheckFailure }
  > {
    const approved = await this.bookPorts
      .forBook(request.workspaceId, bookId)
      .byVersion(version);
    // 번호를 읽은 뒤 절차집이 지워졌다.
    if (!approved) {
      return { ok: false, failure: { code: 'SOP_BOOK_NOT_FOUND' } };
    }
    const labels = procedureBookWorkflowLabels(
      approved.book.tools.map((tool) => tool.binding),
    );
    if (labels.length === 0) return { ok: true, chosen: {} };
    const chosen = labels.map(
      (label) => [label, configuredWorkflow(request.workflows, label)] as const,
    );
    const existing = await this.workflows.findExistingIds(
      [...new Set(chosen.flatMap(([, id]) => (id ? [id] : [])))],
      request.workspaceId,
    );
    const found: Array<[string, string]> = [];
    for (const [workflow, id] of chosen) {
      if (!id || !existing.has(id)) {
        return {
          ok: false,
          failure: {
            code: 'SOP_WORKFLOW_MISSING',
            workflow,
            cause: id ? 'not_found' : 'not_set',
          },
        };
      }
      found.push([workflow, id]);
    }
    return { ok: true, chosen: Object.fromEntries(found) };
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
    configured: Partial<Record<SopConnectionService, string>>,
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

function isConnectionKey(value: string): value is SopConnectionService {
  return (SOP_CONNECTION_SERVICES as readonly string[]).includes(value);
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
): Partial<Record<SopConnectionService, string>> {
  const out: Partial<Record<SopConnectionService, string>> = {};
  if (!connections) return out;
  for (const key of SOP_CONNECTION_SERVICES) {
    const id = connections[key];
    if (typeof id === 'string' && isUuidShaped(id)) out[key] = id;
  }
  return out;
}

/** 이름표에 고른 워크플로우 ID. UUID 모양이 아니면 고르지 않은 것으로 본다. 이름표가 `constructor` 여도 물려받은 속성을 읽지 않는다. */
function configuredWorkflow(
  workflows: SopNodeCheckRequest['workflows'],
  label: string,
): string | undefined {
  if (!workflows || !Object.hasOwn(workflows, label)) return undefined;
  const id = workflows[label];
  return typeof id === 'string' && isUuidShaped(id) ? id : undefined;
}

/**
 * 턴 맥락의 연결 맵. 설정한 서비스 유형마다 `{ integrationId, fromExpression: false }` 다. 연결 필드는 리터럴만 받으므로
 * `fromExpression` 은 늘 false 다. Cafe24 연결 행의 `mall_id` 가 비지 않았으면 `mallId` 로 더한다.
 */
function buildConnections(
  configured: Partial<Record<SopConnectionService, string>>,
  rows: Map<string, IntegrationHead>,
): SopConnections {
  const out: SopConnections = {};
  for (const key of SOP_CONNECTION_SERVICES) {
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
