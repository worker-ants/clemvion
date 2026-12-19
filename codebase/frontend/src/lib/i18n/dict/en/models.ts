export const models = {
  title: "Model Settings",
  tabChat: "Chat",
  tabEmbedding: "Embedding",
  tabRerank: "Rerank",

  addModel: "Add Model",
  editModel: "Edit Model",
  provider: "Provider",
  selectProvider: "Select a provider",
  namePlaceholder: "e.g. GPT-4o Production",
  apiKey: "API Key",
  apiKeyPlaceholderNew: "Enter API Key (optional for self-hosted)",
  apiKeyPlaceholderEdit: "Enter only to change (leave blank to keep existing)",
  baseUrl: "Base URL",
  baseUrlPlaceholder: "e.g. http://localhost:11434/v1",
  defaultModel: "Default Model",
  modelPlaceholder: "Load models, then select",
  rerankModelPlaceholder: "e.g. dragonkue/bge-reranker-v2-m3-ko",
  dimension: "Dimension",
  dimensionPlaceholder: "e.g. 1536 or 3072",
  dimensionAutoHint: "Auto-detected during connection test.",
  dimensionManualHint: "Auto-detect via connection test, or enter manually.",
  temperature: "Temperature",
  temperatureAnthropicHint: "Anthropic models don't receive Temperature.",
  maxTokens: "Max Tokens",
  updateBtn: "Update",

  deleteTitle: "Delete Model Config",
  deleteMessage: "Delete this model config? This cannot be undone.",

  usages: {
    checking: "Checking whether procedure books use this config.",
    inUse:
      "Procedure books whose latest approved version uses this config: {{count}}",
    checkFailed:
      "Couldn't check whether procedure books use this config. Any that do are affected as described below.",
    bookVersion: "v{{version}}",
    impactLabel: "Impact",
    recoveryLabel: "How to recover",
    impact: {
      delete:
        "If you delete this config, stored embeddings can't be used. During conversations, candidate procedures can't be narrowed by embeddings and guides can't be searched.",
      model:
        "If you change the default model, stored embeddings can't be used. During conversations, candidate procedures can't be narrowed by embeddings and guides can't be searched.",
      endpoint:
        "If the same model answers, nothing changes. If a different model answers, candidate procedures and guides may not be found, or the wrong ones may be picked.",
      modelAndEndpoint:
        "If you change the default model, stored embeddings can't be used. During conversations, candidate procedures can't be narrowed by embeddings and guides can't be searched.",
    },
    recovery: {
      delete:
        "Check the default embedding config, then approve the procedure books again.",
      model:
        "Check the default embedding config, then approve the procedure books again. You can also restore the original model.",
      endpoint:
        "Restore the original values. To use a new model, create a new embedding config, set it as the default, and approve the procedure books again. Approving again while this config is still the default doesn't recompute embeddings.",
      modelAndEndpoint:
        "Check the default embedding config, then approve the procedure books again. You can also restore all the values you changed.",
    },
    saveTitle: "Check before you save",
    saveDescription: "This change may affect SOP procedure books.",
    saveConfirm: "Save anyway",
  },

  requiredFields: "Provider, name, and default model are required.",
  apiKeyRequired: "This provider requires an API Key.",
  baseUrlRequired: "This provider requires a Base URL.",

  providerAdded: "Model config added.",
  providerAddFailed: "Failed to add model config.",
  providerUpdated: "Model config updated.",
  providerUpdateFailed: "Failed to update model config.",
  providerDeleted: "Model config deleted.",
  providerDeleteFailed: "Failed to delete model config.",
  providerDefaultUpdated: "Default model updated.",
  setDefaultFailed: "Failed to update default model.",
  connectionSucceeded: "Connection succeeded.",
  connectionSucceededDim: "Connected · detected dimension {{dimension}}.",
  connectionFailed: "Connection failed: {{error}}",
  testFailedShort: "Connection test failed.",

  loadFailed: "Failed to load model configs.",
  noConfigs: "No model configs yet.",

  columnName: "Name",
  columnProvider: "Provider",
  columnModel: "Default Model",
  columnApiKey: "API Key",
  columnActions: "Actions",

  testBtn: "Test",
  defaultBtn: "Set Default",
} as const;
