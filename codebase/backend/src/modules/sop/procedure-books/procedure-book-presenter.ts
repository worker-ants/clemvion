import { limitCheckIssues } from '../book';
import type { ProcedureBook } from './entities/procedure-book.entity';
import type { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import type {
  ProcedureBookDetailDto,
  ProcedureBookLatestVersionDto,
  ProcedureBookSharedTemplateOriginDto,
  ProcedureBookSummaryDto,
  ProcedureBookUserRefDto,
} from './dto/responses/procedure-book-response.dto';
import type { ProcedureBookUsageDto } from './dto/responses/procedure-book-usage-response.dto';
import type {
  ProcedureBookVersionDetailDto,
  ProcedureBookVersionSummaryDto,
} from './dto/responses/procedure-book-version-response.dto';

/**
 * 절차집 응답을 만드는 순수 함수 모음. 근거: NERV `CLE-SOP-BOOK-UI` 「응답」.
 * DB 를 읽지 않는다. 서비스가 읽어 온 행을 받아 응답 모양으로 바꾼다.
 */

/**
 * 최신 승인 버전에서 응답에 필요한 열만 읽은 행. 임베딩 벡터 열은 읽지 않는다. 컴파일 결과는 돌려받지 않고,
 * `uses_knowledge_base` 와 `workflow_labels` 만 데이터베이스가 컴파일 결과에서 계산한다.
 */
export interface LatestVersionRow {
  id: string;
  procedure_book_id: string;
  version: number;
  approved_at: Date;
  approved_by: string;
  services: string[];
  warning_count: number;
  embedding_config_id: string;
  embedding_model: string;
  source_revision: number;
  uses_knowledge_base: boolean;
  /** 워크플로우 바인딩마다 하나. 절차집에 나오는 순서이고 겹칠 수 있다 */
  workflow_labels: string[];
}

/** 승인 버전 목록에서 응답에 필요한 열만 읽은 행. 정의 · 컴파일 결과 · 임베딩 열은 읽지 않는다. */
export interface VersionListRow {
  id: string;
  version: number;
  approved_at: Date;
  approved_by: string;
  note: string | null;
  services: string[];
  warning_count: number;
  embedding_model: string;
}

/** 승인 버전 하나를 응답에 싣는 데 필요한 열. 실행용 컴파일 결과와 임베딩 벡터는 없다. */
export type VersionDetailRow = Pick<
  ProcedureBookVersion,
  | 'id'
  | 'version'
  | 'approvedAt'
  | 'approvedBy'
  | 'note'
  | 'services'
  | 'warnings'
  | 'warningCount'
  | 'embeddingModel'
  | 'definition'
>;

/** 지금 워크스페이스 기본 임베딩 설정. 없으면 null 이다. */
export interface CurrentEmbeddingConfig {
  id: string;
  defaultModel: string;
}

/** 사용처 조회의 행 하나. 노드 하나가 한 행이다. */
export interface ProcedureBookUsageRow {
  workflow_id: string;
  workflow_name: string;
  node_id: string;
  node_label: string;
}

export type UserNames = ReadonlyMap<string, string>;

/** 공유 템플릿 ID 와 지금 게시 버전. 지금 워크스페이스가 쓸 수 있는 템플릿만 있다. */
export type CurrentPublishVersions = ReadonlyMap<string, number>;

export function userRef(id: string, names: UserNames): ProcedureBookUserRefDto {
  // 사용자 FK 는 NO ACTION 이라 행이 남아 있다. 그래도 이름을 못 찾으면 빈 이름으로 둔다(응답 모양을 지킨다).
  return { id, name: names.get(id) ?? '' };
}

/**
 * 버전의 임베딩 설정 ID · 모델이 지금 기본 임베딩 설정과 다르면 다시 승인해야 한다.
 * 기본 설정이 없으면 `false` 다. 화면은 그때 승인 대화상자의 설정 안내로 알린다.
 */
export function needsReapproval(
  row: Pick<LatestVersionRow, 'embedding_config_id' | 'embedding_model'>,
  current: CurrentEmbeddingConfig | null,
): boolean {
  if (current === null) return false;
  return (
    row.embedding_config_id !== current.id ||
    row.embedding_model !== current.defaultModel
  );
}

export function toLatestVersionDto(
  row: LatestVersionRow,
  names: UserNames,
  current: CurrentEmbeddingConfig | null,
): ProcedureBookLatestVersionDto {
  return {
    version: row.version,
    versionId: row.id,
    approvedAt: new Date(row.approved_at).toISOString(),
    approvedBy: userRef(row.approved_by, names),
    services: row.services,
    warningCount: Number(row.warning_count),
    embeddingModel: row.embedding_model,
    needsReapproval: needsReapproval(row, current),
    usesKnowledgeBase: row.uses_knowledge_base,
    workflowLabels: [...new Set(row.workflow_labels)],
  };
}

/**
 * 만들 때 쓴 공유 템플릿. 이름과 게시 버전은 만들 때의 값이다. 게시를 거뒀거나 공유가 끊겼으면 지금 게시 버전만 `null` 이다.
 * 근거: NERV `CLE-SOP-TEMPLATE` REQ-SOPTEMPLATE-011.
 */
export function toSharedTemplateOriginDto(
  book: Pick<
    ProcedureBook,
    'sharedTemplateId' | 'sharedTemplateName' | 'sharedTemplatePublishVersion'
  >,
  publishVersions: CurrentPublishVersions,
): ProcedureBookSharedTemplateOriginDto | null {
  const { sharedTemplateId, sharedTemplateName, sharedTemplatePublishVersion } =
    book;
  if (sharedTemplateName === null || sharedTemplatePublishVersion === null) {
    return null;
  }
  return {
    name: sharedTemplateName,
    publishVersion: sharedTemplatePublishVersion,
    currentPublishVersion:
      sharedTemplateId === null
        ? null
        : (publishVersions.get(sharedTemplateId) ?? null),
  };
}

export function toSummaryDto(
  book: ProcedureBook,
  latest: LatestVersionRow | undefined,
  names: UserNames,
  current: CurrentEmbeddingConfig | null,
  publishVersions: CurrentPublishVersions,
): ProcedureBookSummaryDto {
  return {
    id: book.id,
    name: book.name,
    description: book.description,
    templateKey: book.templateKey,
    sharedTemplate: toSharedTemplateOriginDto(book, publishVersions),
    latestVersion: latest ? toLatestVersionDto(latest, names, current) : null,
    // 승인 버전이 없으면 견줄 대상이 없어 false 다. 승인한 뒤 초안이 바뀌었는지만 알린다.
    hasUnapprovedChanges: latest
      ? latest.source_revision !== book.draftRevision
      : false,
    createdAt: book.createdAt.toISOString(),
    updatedAt: book.updatedAt.toISOString(),
    updatedBy: userRef(book.updatedBy, names),
  };
}

export function toDetailDto(
  book: ProcedureBook,
  latest: LatestVersionRow | undefined,
  names: UserNames,
  current: CurrentEmbeddingConfig | null,
  publishVersions: CurrentPublishVersions,
): ProcedureBookDetailDto {
  return {
    ...toSummaryDto(book, latest, names, current, publishVersions),
    draft: {
      definition: book.draft,
      revision: book.draftRevision,
    },
    embeddingConfigured: current !== null,
  };
}

/**
 * 노드 행을 워크플로우별로 묶는다. 행의 순서(워크플로우 이름 · 노드 이름)를 그대로 지킨다.
 * 근거: NERV `CLE-SOP-BOOK` 「삭제」, `CLE-SOP-BOOK-UI` 「응답」의 사용처 항목.
 */
export function groupProcedureBookUsages(
  rows: readonly ProcedureBookUsageRow[],
): ProcedureBookUsageDto[] {
  const byWorkflow = new Map<string, ProcedureBookUsageDto>();
  for (const row of rows) {
    let usage = byWorkflow.get(row.workflow_id);
    if (!usage) {
      usage = {
        workflowId: row.workflow_id,
        workflowName: row.workflow_name,
        nodes: [],
      };
      byWorkflow.set(row.workflow_id, usage);
    }
    usage.nodes.push({ nodeId: row.node_id, nodeName: row.node_label });
  }
  return [...byWorkflow.values()];
}

export function toVersionSummaryDto(
  row: VersionListRow,
  names: UserNames,
): ProcedureBookVersionSummaryDto {
  return {
    version: row.version,
    versionId: row.id,
    approvedAt: new Date(row.approved_at).toISOString(),
    approvedBy: userRef(row.approved_by, names),
    note: row.note,
    services: row.services,
    warningCount: Number(row.warning_count),
    embeddingModel: row.embedding_model,
  };
}

export function toVersionDetailDto(
  version: VersionDetailRow,
  names: UserNames,
): ProcedureBookVersionDetailDto {
  return {
    version: version.version,
    versionId: version.id,
    approvedAt: version.approvedAt.toISOString(),
    approvedBy: userRef(version.approvedBy, names),
    note: version.note,
    services: version.services,
    warningCount: version.warningCount ?? version.warnings.length,
    embeddingModel: version.embeddingModel,
    definition: version.definition,
    // 한도를 두기 전에 승인한 버전의 경고는 저장된 그대로라 여기서 한도에 맞춘다.
    warnings: limitCheckIssues(version.warnings),
  };
}
