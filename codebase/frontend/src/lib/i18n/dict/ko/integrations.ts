export const integrations = {
  title: "통합",
  description: "외부 서비스와 워크플로우를 연결할 수 있어요",
  new: "새 통합",
  marketplace: "마켓플레이스",
  connected: "연결됨",
  notConnected: "미연결",
  connect: "연결",
  disconnect: "연결 해제",
  configure: "설정",
  credentials: "자격 증명",
  scopes: "권한 범위",
  provider: "제공자",
  status: "상태",
  statusConnected: "연결됨",
  statusDisconnected: "연결 해제됨",
  statusExpired: "만료됨",
  reauthorize: "재인증",
  reauthorized: "재인증을 완료했어요",
  reauthorizeFailed: "재인증에 실패했어요",
  oauthCompleted: "OAuth 인증을 완료했어요",
  oauthFailed: "OAuth 인증에 실패했어요",
  created: "통합을 만들었어요",
  createFailed: "통합 생성에 실패했어요",
  updated: "통합을 수정했어요",
  updateFailed: "통합 수정에 실패했어요",
  deleted: "통합을 삭제했어요",
  deleteFailed: "통합 삭제에 실패했어요",
  deleteConfirm: "이 통합을 삭제할까요?",
  connectionTest: "연결 테스트",
  connectionTestSuccess: "연결 테스트에 성공했어요",
  connectionTestFailed: "연결 테스트에 실패했어요: {{error}}",
  deletedMcpLabel: "삭제된 MCP ({{idShort}}…)",
  missingIntegration: "연결된 통합을 찾을 수 없어요 (삭제됨)",
  loadFailed: "통합을 불러올 수 없어요",
  empty: "연결된 통합이 없어요",
  addIntegration: "통합 추가",
  searchPlaceholder: "통합 검색...",
  scopeAll: "전체",
  statusAll: "전체",
  scopePersonal: "개인",
  scopeOrganization: "조직",
  refreshAria: "새로고침",
  allServices: "모든 서비스",
  statusExpiring: "만료 임박",
  statusError: "오류",
  statusAttention: "주의 필요",
  attentionTitlePlural: "통합 {{count}}건이 주의가 필요해요",
  attentionTitleSingle: "통합 1건이 주의가 필요해요",
  attentionBreakdownExpired: "만료 {{count}}",
  attentionBreakdownExpiring: "만료 임박 {{count}}",
  attentionBreakdownError: "오류 {{count}}",
  attentionClickToFilter: "필터링하려면 클릭",
  attentionClickToOpen: "열려면 클릭",
  loadFailedHint: "통합을 불러올 수 없어요.",
  retry: "다시 시도",
  emptyTitle: "아직 통합이 없어요",
  emptyDescription: "외부 서비스를 연결해 워크플로우에서 사용하세요.",
  sectionOrg: "조직",
  sectionPersonal: "개인",
  paginationSummary: "{{page}} / {{totalPages}} 페이지 · 전체 {{totalItems}}",
  backToList: "통합 목록으로",
  notFound: "통합을 찾을 수 없어요.",
  inUseError: "사용 중인 통합이에요. Usage 탭에서 확인해 주세요.",
  tabOverview: "개요",
  tabSecurity: "보안",
  tabScope: "권한",
  tabUsage: "사용",
  tabActivity: "활동",
  tabDanger: "위험 영역",
  lastUsedRel: "최근 사용: {{relative}}",
  serviceLabel: "서비스",
  authTypeLabel: "인증 유형",
  nameLabel: "이름",
  saveBtn: "저장",
  cancelBtn: "취소",
  editBtn: "수정",
  createdAtLabel: "생성일",
  lastUsedLabel: "최근 사용",
  lastRotatedLabel: "최근 교체",
  tokenExpiresLabel: "토큰 만료",
  tokenExpiresAuto: "자동 갱신 · {{duration}} 후 만료",
  testConnectionBtn: "연결 테스트",
  nameUpdated: "이름을 변경했어요",
  nameUpdateFailed: "이름 변경에 실패했어요",
  connectionPassed: "연결 테스트에 성공했어요",
  webhookReached: "서버에 닿았어요(HTTP {{status}}). 경로와 인증이 맞는지는 확인하지 않았어요.",
  connectionFailedMsg: "테스트 실패: {{error}}",
  testFailedToast: "연결 테스트에 실패했어요",
  authenticationSection: "인증",
  reauthorizeSection: "재인증",
  reauthorizeHint: "새 창에서 제공자에 로그인해 토큰을 갱신해요.",
  reauthorizeBtn: "재인증",
  reauthorizeDisabledPendingInstall:
    "설치가 끝나지 않은 통합은 재인증할 수 없어요. 설치를 먼저 마쳐 주세요.",
  statusInstallTimedOutDetail:
    "설치 기한이 지났어요. 같은 상점을 새로 등록해 주세요",
  reauthorizeDisabledInstallTimeout:
    "설치 기한이 지나 만료된 통합은 재인증할 수 없어요. 이 통합을 지우지 않아도 같은 상점을 새로 등록할 수 있어요. 이름이 겹치면 다른 이름으로 등록해 주세요.",
  reauthorizeDisabledNoAppUrl:
    "App URL 이 없어 재설치를 요청할 수 없어요. 통합을 삭제한 뒤 다시 등록해 주세요.",
  reauthorizeDisabledMakeshop:
    "MakeShop 통합은 재인증할 수 없어요. 문제가 생기면 통합을 삭제한 뒤 다시 등록해 주세요. 상점에서 앱을 다시 설치해도 기존 통합은 복구되지 않아요.",
  reauthorizeHintCafe24Private:
    "재설치를 요청한 뒤 Cafe24 Developers 에서 '테스트 실행'을 누르면 토큰이 갱신돼요.",
  cafe24ReinstallRequestedTitle: "Cafe24 Developers 에서 '테스트 실행'을 눌러 주세요",
  cafe24ReinstallRequestedDesc:
    "재설치를 요청했어요. Cafe24 Developers 의 앱 화면에서 '테스트 실행'을 누르면 동의 화면이 열려요. 동의하면 새 토큰으로 바뀌어요. 요청은 24시간 동안 유효해요.",
  cafe24ReinstallRequestedAt: "요청 시각: {{at}}",
  reauthorizeOpened: "재인증 창을 열었어요",
  integrationReset: "통합을 초기화했어요",
  reauthorizeFailedToast: "재인증을 시작하지 못했어요",
  rotateSection: "자격 증명 교체",
  rotateBtn: "교체",
  rotateHint: "기존 값은 마스킹되어 있어요. 새 값으로 교체할 필드만 입력해 주세요.",
  credentialsRotated: "자격 증명을 교체했어요",
  rotateFailedDefault: "교체에 실패했어요",
  never: "없음",
  currentScopes: "현재 권한",
  noScopes: "기록된 권한이 없어요.",
  missingScopesDetected: "누락된 권한이 감지됐어요",
  requestScopesTitle: "추가 권한 요청",
  requestScopesHint: "이미 허용된 권한을 선택해도 변경되지 않아요. 새 OAuth 흐름이 시작돼요.",
  alreadyGranted: "(이미 허용됨)",
  requestScopesBtn: "권한 요청",
  scopeRequestOpened: "권한 요청 창을 열었어요",
  requestScopesFailed: "권한 요청에 실패했어요",
  requestScopesDisabledMakeshop:
    "MakeShop 통합은 권한을 추가할 수 없어요. 권한이 더 필요하면 통합을 삭제한 뒤 필요한 권한으로 다시 등록해 주세요.",
  requestScopesDisabledInstallTimeout:
    "설치 기한이 지나 만료된 통합은 권한을 추가할 수 없어요. 이 통합을 지우지 않아도 필요한 권한으로 같은 상점을 새로 등록할 수 있어요. 이름이 겹치면 다른 이름으로 등록해 주세요.",
  requestScopesDisabledNoAppUrl:
    "App URL 이 없어 권한 추가를 요청할 수 없어요. 통합을 삭제한 뒤 다시 등록해 주세요.",
  cafe24PrivateScopeRequestTitle:
    "Cafe24 Developers 에서 권한을 추가해 주세요",
  cafe24PrivateScopeRequestDesc:
    "Cafe24 Developers 의 앱 권한 설정에서 추가 scope 를 활성화한 뒤 '테스트 실행' 을 다시 누르면 새 token 으로 갱신돼요. (Private 앱은 외부에서 OAuth 화면을 띄울 수 없어 Cafe24 측 작업이 필요해요.)",
  cafe24PrivateScopeRequestScopesAdded: "추가된 권한",
  noScopeOptionsAvailable: "이 서비스에는 추가로 요청할 권한이 없어요.",
  scopeOnlyOauth: "권한 관리는 OAuth 통합에서만 사용할 수 있어요.",
  usageEmpty: "현재 이 통합을 사용 중인 워크플로우 노드가 없어요.",
  usageSummary: "{{workflows}}개 워크플로우의 {{nodes}}개 노드에서 사용 중이에요.",
  usageMcpBadge: "MCP",
  usageSopBadge: "SOP",
  usageOpenWorkflow: "워크플로우 열기",
  // 삭제 차단 다이얼로그 (§7.2)
  deleteBlockedTitle: '"{{name}}" 통합을 삭제할 수 없어요',
  deleteBlockedDescription: "아직 아래 워크플로우 노드가 이 통합을 사용하고 있어요.",
  deleteBlockedHint: "삭제하려면 먼저 이 노드들에서 통합 참조를 교체하거나 제거해 주세요.",
  deleteBlockedClose: "닫기",
  activityEmpty: "최근 7일간 호출 기록이 없어요.",
  activitySummary: "최근 7일: {{total}}회 호출 · 성공률 {{rate}}%",
  activityDisconnectedTitle: "새 활동이 기록되지 않고 있어요",
  activityDisconnectedHint:
    "이 통합이 연결되어 있지 않아 새 호출이 기록되지 않아요. 개요 탭에서 상태를 확인하고 다시 연결하세요.",
  activityDisconnectedAction: "상태 확인",
  activityWhen: "시간",
  activityApi: "API",
  activityApiUnknown: "—",
  activityStatus: "상태",
  activityDuration: "소요",
  activityError: "오류",
  scopeChangeTitle: "공개 범위 변경",
  scopeChangeHint: "개인과 조직 사이를 이동하면 자격 증명의 공유 범위가 바뀌어요. 관리자만 변경할 수 있어요.",
  scopeApply: "적용",
  scopeChangeConfirm: "자격 증명을 워크스페이스 멤버 모두와 공유해요. 계속할까요?",
  scopeUpdated: "공개 범위를 변경했어요",
  scopeUpdateFailedDefault: "공개 범위 변경에 실패했어요",
  scopeToPersonalConfirm: "개인으로 바꾸면 이 통합을 만든 사람만 이 통합을 보고 쓸 수 있어요. 계속할까요?",
  scopeToPersonalWarningTitle: "개인으로 바꾸면 실행이 실패하는 워크플로우가 있어요",
  scopeToPersonalWarningDescription: "아래 워크플로우는 이 통합을 만든 사람이 만들지 않았어요. 개인으로 바꾸면 이 노드들이 통합을 쓰지 못해 실행이 실패해요.",
  scopeToPersonalWarningConfirm: "개인으로 바꾸기",
  scopeUsagesFailed: "사용처를 확인하지 못해 공개 범위를 바꾸지 않았어요",
  dangerDeleteTitle: "통합 삭제",
  dangerDeleteHint: "워크플로우 노드가 이 통합을 참조 중이면 삭제가 차단돼요.",
  dangerDeleteBtn: "통합 삭제",
  confirmDeleteBtn: "삭제 확정",
  timeJustNow: "방금 전",
  timeMinutesAgo: "{{minutes}}분 전",
  timeHoursAgo: "{{hours}}시간 전",
  timeDaysAgo: "{{days}}일 전",
  unknownService: "알 수 없는 서비스 유형: {{type}}",
  stepCounter: "{{current}}/2단계",
  connectWith: "{{name}} 연결하기",
  nameRequired: "통합 이름을 입력해 주세요",
  selectAtLeastOneScope: "하나 이상의 권한을 선택해 주세요",
  completeOauth: "계속하기 전에 OAuth 인증을 완료해 주세요",
  selectAuthType: "인증 유형을 선택해 주세요",
  fieldRequired: "{{label}}은(는) 필수예요",
  namePlaceholderWithService: "My {{name}}",
  scopeHint: "조직 범위로 설정하려면 관리자 권한이 필요해요.",
  authTypeLabel2: "인증 유형",
  oauthScopesLabel: "OAuth 권한",
  recommendedBadge: "권장",
  approvalRequiredBadge: "별도 승인",
  approvalRequiredTooltip:
    "카페24 본사 승인이 필요한 권한이에요. 미승인 상태로 동의를 시도하면 invalid_scope 로 실패하거나, 인증 후 호출 시 403 이 반환될 수 있어요.",
  approvalInquiryLink: "Cafe24 개발자센터 문의 →",
  cafe24RestrictedScopeNotice:
    "선택한 권한 중 카페24 본사 승인이 필요한 항목이 있어요 ({{count}}개). 미승인 상태로 진행하면 OAuth 또는 호출 단계에서 실패할 수 있어요.",
  cafe24RestrictedApprovalApiError:
    "이 권한은 카페24 별도 승인이 필요해요 — {{scopes}}",
  cafe24ScopeWarning:
    "Cafe24 는 앱 설정에 사전 등록된 권한만 OAuth 요청을 허용해요. 선택한 권한이 Cafe24 Developers → 내 앱 → 사용 권한(Scope) 에 모두 체크돼 있어야 하며, 하나라도 누락되면 OAuth 가 invalid_scope 로 거부돼요. 처음에는 1개만 켜고 동작을 확인한 뒤 점진적으로 늘리길 권해요.",
  cafe24PrivatePendingTitle: "Cafe24 Developers 설정을 완료해 주세요",
  cafe24PrivatePendingDesc:
    "통합이 연결 대기 상태로 생성됐어요. Cafe24 Developers 에서 아래 URL 을 등록하고 테스트 실행을 완료하면 자동으로 활성화돼요.",
  cafe24AppUrlLabel: "App URL (Cafe24 Developers → 개발 정보에 등록)",
  cafe24CallbackUrlLabel: "Redirect URI (Cafe24 Developers → 개발 정보에 등록)",
  cafe24PrivatePendingSteps:
    "① Cafe24 Developers → 내 앱 → 개발 정보에서 App URL 과 Redirect URI 를 위 값으로 전체 복사해서 등록하세요 (App URL 은 끝의 22자 토큰까지 모두 포함). ② 사용 권한(Scope) 이 요청한 scope 와 일치하는지 확인하세요. ③ 테스트 실행 버튼을 클릭하고 mall_id 를 입력하세요. 동의 후 통합이 활성화돼요.",
  cafe24PrivatePendingViewList: "통합 상세 보기",
  cafe24PrivatePendingWaiting:
    "Cafe24 테스트 실행 완료를 기다리는 중… (자동 새로고침)",
  cafe24PrivatePendingTimedOut:
    "10분이 지나도 활성화되지 않았어요. 페이지를 새로고침해 다시 확인하거나 통합 상세를 여세요.",
  cafe24PrivatePendingExpired:
    "설치가 24시간 안에 완료되지 않아 만료됐어요. 이 통합을 지우지 않아도 같은 상점을 새로 등록할 수 있어요. 이름이 겹치면 다른 이름으로 등록해 주세요.",
  cafe24PrivatePendingTerminal:
    "이 통합은 더 이상 대기 상태가 아니에요. 상세 페이지에서 상태와 다음 단계를 확인하세요.",
  cafe24PrivatePendingLastErrorLabel: "마지막 콜백 오류",
  cafe24DetailAppUrlTitle: "Cafe24 App URL",
  cafe24DetailAppUrlDesc:
    "Cafe24 Developers → 내 앱 → 개발 정보의 '앱 URL' 에 이 값을 등록하세요. 카페24 admin 의 '앱으로 가기' / Cafe24 Developers 의 '테스트 실행' 모두 이 URL 을 호출해요. URL 이 일치하지 않으면 HMAC 검증이 실패해 호출이 거부돼요.",
  oauthPopupClosedNoResult:
    "OAuth 팝업이 결과 없이 닫혔어요. 다시 시도하거나 페이지를 새로고침 해주세요.",
  copied: "복사됨",
  waitingPopup: "제공자 팝업 응답을 기다리는 중…",
  oauthComplete: "OAuth 인증이 완료됐어요.",
  authorizePrompt: "제공자에서 이 통합을 승인해 주세요.",
  timesOutHint: "5분 후 자동으로 취소돼요.",
  continueBtn: "계속하기",
  backToAuth: "인증으로 돌아가기",
  saveIntegration: "통합 저장",
  testingCredentials: "자격 증명을 테스트 중이에요...",
  validationFailed: "유효성 검사에 실패했어요",
  readyToSave: "저장 준비 완료",
  runningProbe: "서비스 레지스트리에 대한 프리뷰 테스트를 실행하고 있어요.",
  checkAuthRetry: "인증 단계를 확인한 뒤 다시 시도해 주세요.",
  readyMessage: "{{service}} '{{name}}' 자격 증명이 준비됐어요. 첫 사용 시 연결이 검증돼요.",
  integrationCreatedToast: "통합을 만들었어요",
  integrationCreateFailedDefault: "통합 생성에 실패했어요",
  oauthStartFailed: "OAuth 시작에 실패했어요",
  oauthContinueInPopup: "팝업에서 계속 진행해 주세요. 완료되면 이 창이 업데이트돼요.",
  oauthTimedOutMessage: "5분 내에 팝업이 응답하지 않아 OAuth가 취소됐어요.",
  oauthTimedOutShort: "인증 시간이 초과됐어요. 다시 시도해 주세요.",
  oauthFailedShort: "OAuth에 실패했어요",
  oauthCompletedToast: "OAuth가 완료됐어요. 저장을 계속해 주세요.",
  // OAuth 콜백 팝업 실패 코드별 문구 (CLE-INT-OAUTH-CALLBACK 「에러 매핑」, Task CLE-T-3WGPC0)
  oauthCallbackDenied: "인증을 취소했어요. 연결하려면 다시 시도해 주세요.",
  oauthCallbackStateInvalid: "인증 요청을 확인하지 못했어요. 연결을 처음부터 다시 시작해 주세요.",
  oauthCallbackStateExpired: "인증 요청 시간이 지났어요. 다시 시도해 주세요.",
  oauthCallbackCodeMissing: "인증 코드를 받지 못했어요. 다시 시도해 주세요.",
  oauthCallbackTokenExchangeFailed: "서비스에서 토큰을 받지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  oauthCallbackInvalidScope: "Cafe24 가 요청한 권한 범위를 거부했어요. 앱의 권한 설정을 확인해 주세요.",
  oauthCallbackInstallExpired: "설치 기한이 지나 만료된 통합이에요. 새로 연결해 주세요.",
  reauthorizeBtn2: "재인증",
  // ----- Cafe24 mall_id 중복 사전 감지 (2026-05-16) -----
  // mall_id 입력 시점에 precheck endpoint 호출 → conflict 발견 시 inline
  // 경고 배너 + Connect 버튼 disable. spec/2-navigation/4-integration.md §9.2.
  cafe24DuplicateMallTitle: "이 mall ID 는 이미 연결되어 있어요",
  cafe24DuplicateMallConnectedDesc:
    "같은 워크스페이스에 같은 mall_id 의 Cafe24 통합이 이미 활성 상태로 연결돼 있어요. 기존 통합을 사용하거나 삭제한 뒤 다시 등록해 주세요.",
  cafe24DuplicateMallPendingDesc:
    "같은 mall_id 의 Cafe24 통합이 이미 설치 대기 중이에요. 기존 통합을 사용해 install 을 마치거나, 통합 상세에서 삭제한 뒤 다시 등록해 주세요.",
  cafe24DuplicateMallExpiredDesc:
    "같은 mall_id 의 Cafe24 통합이 이미 만료 상태로 존재해요. 새 통합을 등록하려면 먼저 기존 통합을 삭제해 주세요.",
  cafe24DuplicateMallErrorDesc:
    "같은 mall_id 의 Cafe24 통합이 이미 오류 상태로 존재해요. 통합 상세에서 재인증을 시도하거나 삭제한 뒤 다시 등록해 주세요.",
  cafe24DuplicateMallViewExisting: "기존 통합 열기",
  // 사후 toast 의 한글 primary 메시지. backend 영문 message 는 (괄호) 안에 보조 표시.
  cafe24DuplicateMallToast: "이 mall ID 는 이미 연결되어 있어 추가할 수 없어요",
  // 통합 추가 오류 토스트(CLE-T-EDQYGH). 설치 대기 409 는 기한 문장을 뒤에 붙인다.
  cafe24InstallPendingByOtherToast:
    "같은 상점에 다른 멤버가 시작한 Cafe24 Private 설치가 기다리고 있어요.",
  makeshopInstallPendingByOtherToast:
    "같은 client_id 로 다른 멤버가 시작한 MakeShop 설치가 기다리고 있어요.",
  retryAfterPendingInstallExpiry:
    "{{expiresAt}} 이후에 다시 시도해 주세요.",
  editorRequiredToast:
    "편집자 이상만 통합을 추가하거나 바꿀 수 있어요.",
  adminRequiredToast:
    "조직 통합은 관리자 이상만 추가하거나 바꿀 수 있어요.",
  // 이름 충돌(INTEGRATION_NAME_TAKEN)과 만든 사람이 나간 조직 통합의 개인 전환 거절(INTEGRATION_OWNER_NOT_MEMBER).
  // NERV CLE-INT-MANAGE 「에러 코드」 · REQ-INTMGMT-067, Task CLE-T-PS7JQY.
  nameTakenToast:
    "같은 이름의 통합이 이미 있어요. 다른 이름을 입력해 주세요.",
  ownerNotMemberToast:
    "이 통합을 만든 사람이 워크스페이스에 없어 개인 통합으로 바꿀 수 없어요. 조직 통합으로 두거나 삭제해 주세요.",
  addIntegrationForbidden:
    "통합 추가는 편집자 이상만 할 수 있어요.",
  pendingInstallScopeKept:
    "설치를 기다리던 기존 통합을 이어서 써요. 공개 범위는 기존 값인 «{{scope}}» 그대로예요.",
  cafe24DuplicateMallChecking: "확인 중…",
  // ----- Cafe24 begin-time validation (frontend 사전 검증) -----
  // backend OAuth begin 의 mirror — 사용자가 popup 열기 전에 잡아준다.
  cafe24ValidateMallIdPattern:
    "Mall ID 는 3~50자의 영문 소문자·숫자·하이픈만 가능해요.",
  cafe24ValidateAppType: "Cafe24 앱 유형은 public 또는 private 여야 해요.",
  cafe24ValidatePrivateClientIdRequired:
    "Private 앱은 client_id 가 필수예요.",
  cafe24ValidatePrivateClientSecretRequired:
    "Private 앱은 client_secret 이 필수예요.",
  // ----- MakeShop (install-first confidential client) -----
  // cafe24 Private 대응 — client_id/client_secret 입력 + App URL 등록 + 설치 폴링.
  // shop_uid 는 begin 에 없고 ShopStore 설치 redirect 로 도착.
  // spec/2-navigation/4-integration.md §5.9.
  makeshopExtraFieldsHint:
    "MakeShop 파트너센터에서 발급한 OAuth client_id / client_secret 을 입력하세요. 상점 식별자(shop_uid)는 입력하지 않아요 — ShopStore 앱 설치 시 자동으로 전달돼요.",
  makeshopValidateClientIdRequired: "MakeShop client_id 가 필수예요.",
  makeshopValidateClientSecretRequired: "MakeShop client_secret 이 필수예요.",
  makeshopPendingTitle: "MakeShop 파트너센터 설정을 완료해 주세요",
  makeshopPendingDesc:
    "통합이 연결 대기 상태로 생성됐어요. MakeShop 파트너센터의 ShopStore 앱에 아래 URL 을 등록하고, 상점에서 앱을 설치하면 자동으로 활성화돼요.",
  makeshopAppUrlLabel: "App URL (MakeShop 파트너센터 ShopStore 앱에 등록)",
  makeshopCallbackUrlLabel: "Redirect URI (MakeShop 파트너센터에 등록)",
  makeshopPendingSteps:
    "① MakeShop 파트너센터 → ShopStore 앱 설정에서 App URL 과 Redirect URI 를 위 값으로 전체 복사해서 등록하세요 (App URL 은 끝의 설치 토큰까지 모두 포함). ② 요청한 scope 가 앱 권한과 일치하는지 확인하세요. ③ 상점에서 앱을 설치하면 통합이 활성화돼요.",
  makeshopPendingViewList: "통합 상세 보기",
  makeshopPendingWaiting: "MakeShop 앱 설치 완료를 기다리는 중… (자동 새로고침)",
  makeshopPendingTimedOut:
    "10분이 지나도 활성화되지 않았어요. 페이지를 새로고침해 다시 확인하거나 통합 상세를 여세요.",
  makeshopPendingExpired:
    "설치가 제한 시간 안에 완료되지 않아 만료됐어요. 이 통합을 지우지 않아도 같은 상점을 새로 등록할 수 있어요. 이름이 겹치면 다른 이름으로 등록해 주세요.",
  makeshopPendingTerminal:
    "이 통합은 더 이상 대기 상태가 아니에요. 상세 페이지에서 상태와 다음 단계를 확인하세요.",
  makeshopPendingLastErrorLabel: "마지막 콜백 오류",
  // 알려진 statusReason → 사용자 친화 메시지 (W7: 내부 에러 원문 노출 방지)
  makeshopErrorOauthTokenExchangeFailed:
    "OAuth 토큰 교환에 실패했어요. MakeShop 파트너센터에서 설정을 확인하고 앱을 다시 설치해 주세요.",
  makeshopErrorOauthStateMismatch:
    "OAuth 상태 값이 일치하지 않아요. 설치 흐름을 다시 시작해 주세요.",
  makeshopErrorOauthStateExpired:
    "OAuth 상태 값이 만료됐어요. 설치 흐름을 다시 시작해 주세요.",
  makeshopErrorOauthInvalidScope:
    "요청한 scope 가 앱 권한과 일치하지 않아요. 파트너센터 앱 설정에서 scope 를 확인해 주세요.",
  makeshopErrorGenericCallback:
    "설치 중 문제가 발생했어요. 파트너센터 설정을 확인하고 다시 시도해 주세요.",
  makeshopDetailAppUrlTitle: "MakeShop App URL",
  makeshopDetailAppUrlDesc:
    "MakeShop 파트너센터의 ShopStore 앱 'App URL' 에 이 값을 등록하세요. 상점의 앱 설치가 이 URL 을 호출해요. URL 이 일치하지 않으면 HMAC 검증이 실패해 호출이 거부돼요.",
} as const;
