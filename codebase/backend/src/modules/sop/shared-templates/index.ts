/**
 * 공유 템플릿이 폴더 밖에 여는 자리. 절차집의 게시와 만들기(`../procedure-books`)의 운영 코드는 여기서만 가져온다. 템플릿 행과 공유 대상
 * 행을 읽고 쓰는 SQL 은 모두 이 폴더에 있다. 근거: NERV `CLE-SOP-TEMPLATE`.
 */
export { ChangeSharedTemplateTargetsDto } from './dto/change-shared-template-targets.dto';
export { SharedProcedureBookTemplateDetailDto } from './dto/responses/shared-procedure-book-template-response.dto';
export { recordSharedTemplateAudit } from './shared-procedure-book-template-audit';
export {
  sharedTemplateDefinitionInvalid,
  sharedTemplateReviewRequired,
  sharedTemplateSourceNotApproved,
  sharedTemplateVersionConflict,
} from './shared-procedure-book-template-exceptions';
export {
  SHARED_TEMPLATE_DESCRIPTION_MAX_LENGTH,
  SHARED_TEMPLATE_NAME_MAX_LENGTH,
  SHARED_TEMPLATE_TARGET_LIMIT,
} from './shared-procedure-book-template-limits';
export {
  findCurrentPublishVersions,
  findPublishedTemplateDetail,
} from './shared-procedure-book-template.query';
export {
  findPublishVersionOfBook,
  insertSharedTemplate,
  lockUsableSharedTemplate,
  republishSharedTemplate,
  type UsableSharedTemplate,
} from './shared-procedure-book-template.store';
export { applyShareTargetChange } from './shared-procedure-book-template-targets';
