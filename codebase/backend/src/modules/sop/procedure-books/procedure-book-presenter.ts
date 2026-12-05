import { ConflictException, NotFoundException } from '@nestjs/common';
import { PROCEDURE_BOOK_REVISION_CONFLICT } from '../book';
import type { ProcedureBook } from './entities/procedure-book.entity';
import type { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import type {
  ProcedureBookDetailDto,
  ProcedureBookLatestVersionDto,
  ProcedureBookSummaryDto,
  ProcedureBookUserRefDto,
} from './dto/responses/procedure-book-response.dto';
import type { ProcedureBookUsageDto } from './dto/responses/procedure-book-usage.dto';
import type {
  ProcedureBookVersionDetailDto,
  ProcedureBookVersionSummaryDto,
} from './dto/responses/procedure-book-version-response.dto';
import type { ProcedureBookExportTarget } from './procedure-book-version-param';

/**
 * 절차집 응답을 만드는 순수 함수 모음. 근거: NERV `CLE-SOP-BOOK-UI` 「응답」.
 * DB 를 읽지 않는다. 서비스가 읽어 온 행을 받아 응답 모양으로 바꾼다.
 */

/** 최신 승인 버전에서 응답에 필요한 열만 읽은 행. 임베딩 벡터 열은 읽지 않는다. */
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

function userRef(id: string, names: UserNames): ProcedureBookUserRefDto {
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
  };
}

export function toSummaryDto(
  book: ProcedureBook,
  latest: LatestVersionRow | undefined,
  names: UserNames,
  current: CurrentEmbeddingConfig | null,
): ProcedureBookSummaryDto {
  return {
    id: book.id,
    name: book.name,
    description: book.description,
    templateKey: book.templateKey,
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
): ProcedureBookDetailDto {
  return {
    ...toSummaryDto(book, latest, names, current),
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
    warningCount: version.warnings.length,
    embeddingModel: version.embeddingModel,
    definition: version.definition,
    warnings: version.warnings,
  };
}

/** 파일 이름에 쓸 수 없는 글자. Windows 가 막는 글자와 제어 문자(U+0000 ~ U+001F, U+007F)다. */
const FILE_NAME_FORBIDDEN_CHARS = new Set('\\/:*?"<>|');

function isForbiddenFileNameChar(char: string): boolean {
  const code = char.charCodeAt(0);
  return code <= 0x1f || code === 0x7f || FILE_NAME_FORBIDDEN_CHARS.has(char);
}

/**
 * 내보내기 파일 이름. 승인 버전은 `<절차집 이름>-v<번호>.yaml`, 초안은 `<절차집 이름>-draft.yaml` 이다.
 * 파일 이름에 쓸 수 없는 글자는 `_` 로 바꾼다. 근거: NERV `CLE-SOP-BOOK-UI` 「가져오기와 내보내기」.
 */
export function procedureBookExportFileName(
  name: string,
  target: ProcedureBookExportTarget,
): string {
  const safeName = Array.from(name, (char) =>
    isForbiddenFileNameChar(char) ? '_' : char,
  ).join('');
  const suffix = target === 'draft' ? 'draft' : `v${target}`;
  return `${safeName}-${suffix}.yaml`;
}

/** 404 `RESOURCE_NOT_FOUND`. 다른 워크스페이스의 절차집도 없는 것으로 본다. 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-004. */
export function procedureBookNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'RESOURCE_NOT_FOUND',
    message: 'Procedure book not found',
  });
}

/** 404 `RESOURCE_NOT_FOUND`. 그 번호의 승인 버전이 없다. */
export function procedureBookVersionNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'RESOURCE_NOT_FOUND',
    message: 'Procedure book version not found',
  });
}

/** 409 `PROCEDURE_BOOK_REVISION_CONFLICT`. 근거: NERV `CLE-SOP-BOOK` REQ-SOPBOOK-005. */
export function revisionConflict(currentRevision: number): ConflictException {
  return new ConflictException({
    code: PROCEDURE_BOOK_REVISION_CONFLICT,
    message:
      'The procedure book draft was changed by another request. Reload and try again.',
    details: { currentRevision },
  });
}
