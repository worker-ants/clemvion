export const models = {
  title: "모델 설정",
  tabChat: "Chat",
  tabEmbedding: "Embedding",
  tabRerank: "Rerank",

  addModel: "모델 추가",
  editModel: "모델 수정",
  provider: "프로바이더",
  selectProvider: "프로바이더 선택",
  namePlaceholder: "예: GPT-4o Production",
  apiKey: "API Key",
  apiKeyPlaceholderNew: "API Key 입력 (자가호스팅은 선택)",
  apiKeyPlaceholderEdit: "변경 시에만 입력 (비우면 기존 키 유지)",
  baseUrl: "Base URL",
  baseUrlPlaceholder: "예: http://localhost:11434/v1",
  defaultModel: "기본 모델",
  modelPlaceholder: "모델을 불러온 뒤 선택하세요",
  rerankModelPlaceholder: "예: dragonkue/bge-reranker-v2-m3-ko",
  dimension: "차원(Dimension)",
  dimensionPlaceholder: "예: 1536 또는 3072",
  dimensionAutoHint: "연결 테스트 시 자동 감지된 차원이에요.",
  dimensionManualHint: "연결 테스트로 자동 감지하거나 직접 입력하세요.",
  temperature: "Temperature",
  temperatureAnthropicHint: "Anthropic 모델에는 Temperature 를 보내지 않아요.",
  maxTokens: "Max Tokens",
  updateBtn: "수정",

  deleteTitle: "모델 설정 삭제",
  deleteMessage: "이 모델 설정을 삭제할까요? 되돌릴 수 없어요.",

  usages: {
    checking: "이 설정을 쓰는 절차집이 있는지 확인하고 있어요.",
    inUse: "절차집 {{count}}개의 최신 승인 버전이 이 설정을 써요.",
    checkFailed:
      "이 설정을 쓰는 절차집이 있는지 확인하지 못했어요. 쓰는 절차집이 있으면 아래 영향을 받아요.",
    bookVersion: "v{{version}}",
    impactLabel: "영향",
    recoveryLabel: "복구 방법",
    impact: {
      delete:
        "설정을 지우면 저장된 임베딩을 쓸 수 없어요. 대화에서 임베딩으로 후보 절차를 추리지 못하고 안내 문서를 검색하지 못해요.",
      model:
        "기본 모델을 바꾸면 저장된 임베딩을 쓸 수 없어요. 대화에서 임베딩으로 후보 절차를 추리지 못하고 안내 문서를 검색하지 못해요.",
      endpoint:
        "같은 모델이 응답하면 영향이 없어요. 다른 모델이 응답하면 후보 절차와 안내 문서를 찾지 못하거나 엉뚱한 것을 고를 수 있어요.",
      modelAndEndpoint:
        "기본 모델을 바꾸면 저장된 임베딩을 쓸 수 없어요. 대화에서 임베딩으로 후보 절차를 추리지 못하고 안내 문서를 검색하지 못해요.",
    },
    recovery: {
      delete: "기본 임베딩 설정을 확인한 뒤 절차집을 다시 승인하세요.",
      model:
        "기본 임베딩 설정을 확인한 뒤 절차집을 다시 승인하세요. 원래 모델로 되돌려도 돼요.",
      endpoint:
        "원래 값으로 되돌리세요. 새 모델을 쓰려면 새 임베딩 설정을 만들어 기본으로 지정한 뒤 절차집을 다시 승인하세요. 이 설정이 기본인 채로 다시 승인하면 임베딩을 새로 계산하지 않아요.",
      modelAndEndpoint:
        "기본 임베딩 설정을 확인한 뒤 절차집을 다시 승인하세요. 바꾼 값을 모두 원래대로 되돌려도 돼요.",
    },
    saveTitle: "저장하기 전에 확인하세요",
    saveDescription: "이 변경은 SOP 절차집에 영향을 줄 수 있어요.",
    saveConfirm: "그대로 저장",
  },

  requiredFields: "프로바이더·이름·기본 모델은 필수예요.",
  apiKeyRequired: "이 프로바이더는 API Key가 필요해요.",
  baseUrlRequired: "이 프로바이더는 Base URL이 필요해요.",

  providerAdded: "모델 설정을 추가했어요.",
  providerAddFailed: "모델 설정 추가에 실패했어요.",
  providerUpdated: "모델 설정을 수정했어요.",
  providerUpdateFailed: "모델 설정 수정에 실패했어요.",
  providerDeleted: "모델 설정을 삭제했어요.",
  providerDeleteFailed: "모델 설정 삭제에 실패했어요.",
  providerDefaultUpdated: "기본 모델을 변경했어요.",
  setDefaultFailed: "기본 모델 변경에 실패했어요.",
  connectionSucceeded: "연결에 성공했어요.",
  connectionSucceededDim: "연결 성공 · 차원 {{dimension}} 감지됨.",
  connectionFailed: "연결 실패: {{error}}",
  testFailedShort: "연결 테스트에 실패했어요.",

  loadFailed: "모델 설정을 불러오지 못했어요.",
  noConfigs: "등록된 모델 설정이 없어요.",

  columnName: "이름",
  columnProvider: "프로바이더",
  columnModel: "기본 모델",
  columnApiKey: "API Key",
  columnActions: "작업",

  testBtn: "테스트",
  defaultBtn: "기본 설정",
} as const;
