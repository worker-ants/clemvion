"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  modelConfigsApi,
  type ModelConfigData,
  type ModelConfigKind,
  type ModelConfigUsage,
} from "@/lib/api/model-configs";
import { toast } from "sonner";
import { useT } from "@/lib/i18n";
import {
  detectEmbeddingConfigChange,
  type EmbeddingConfigChange,
} from "./model-config-usage-impact";
import { validateModelConfigForm } from "./validate-model-config-form";

export const DEFAULT_TEMPERATURE = 0.7;
export const DEFAULT_MAX_TOKENS = 4096;

/** Payload shape for model config update mutations. */
export interface ModelConfigUpdatePayload {
  provider: string;
  name: string;
  defaultModel: string;
  baseUrl?: string;
  apiKey?: string;
  defaultParams?: { temperature: number; max_tokens: number };
  dimension?: number;
}

/** 절차집이 쓰는 임베딩 설정이라 사용자의 확인을 기다리는 저장. */
export interface PendingConfigUpdate {
  id: string;
  data: ModelConfigUpdatePayload;
  change: Exclude<EmbeddingConfigChange, "delete">;
  /** 이 설정을 쓰는 절차집. null 이면 목록을 받지 못한 것이다. */
  usages: ModelConfigUsage[] | null;
}

/** Public return type of useModelConfigForm. */
export interface UseModelConfigFormReturn {
  /** id of the config being edited, or null for create mode. */
  editId: string | null;
  // field values
  provider: string;
  name: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature: string;
  maxTokens: string;
  dimension: string;
  // setters
  /** Set the provider value. */
  setProvider: (v: string) => void;
  /** Set the config name. */
  setName: (v: string) => void;
  /** Set the API key (empty string on edit = keep existing). */
  setApiKey: (v: string) => void;
  /** Set the base URL. */
  setBaseUrl: (v: string) => void;
  /** Set the default model identifier. */
  setModel: (v: string) => void;
  /** Set temperature as a string (parseFloat on save). */
  setTemperature: (v: string) => void;
  /** Set max_tokens as a string (parseInt on save). */
  setMaxTokens: (v: string) => void;
  /** Set embedding dimension as a string (parseInt on save). */
  setDimension: (v: string) => void;
  // derived flags
  /** True when kind === "chat". */
  showParams: boolean;
  /** True when kind === "embedding". */
  showDimension: boolean;
  // actions
  /** Seed the form from an existing config, or reset to defaults when null. */
  openFor: (config: import("@/lib/api/model-configs").ModelConfigData | null) => void;
  /** Validate and submit (create or update). */
  handleSave: () => void;
  /** True while a mutation or the procedure book lookup before saving is in-flight. */
  isPending: boolean;
  /** 확인 창에서 답을 기다리는 저장. 없으면 null 이다. */
  pendingUpdate: PendingConfigUpdate | null;
  /** 확인 창에서 확인했을 때 잡아 둔 값을 저장한다. */
  confirmPendingUpdate: () => void;
  /** 저장 전 조회와 확인을 그만둔다. 늦게 온 조회 결과도 버린다. 입력한 값은 그대로 둔다. */
  discardPendingUpdate: () => void;
}

interface UseModelConfigFormArgs {
  kind: ModelConfigKind;
  /** 편집 대상 config (null = 신규 생성). */
  editConfig: ModelConfigData | null;
  /** create/update 성공 시 호출 — 보통 dialog 를 닫는다. */
  onClose: () => void;
}

/**
 * ModelConfig 생성/편집 폼의 모든 상태·create/update mutation·검증·payload 조립을 소유한다.
 * row-level 작업(setDefault/test/delete)은 매니저에 남고, 여기엔 form CRUD 만 둔다.
 */
export function useModelConfigForm({
  kind,
  editConfig,
  onClose,
}: UseModelConfigFormArgs): UseModelConfigFormReturn {
  const t = useT();
  const queryClient = useQueryClient();

  const editId = editConfig?.id ?? null;

  const [provider, setProvider] = useState("");
  const [name, setName] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [temperature, setTemperature] = useState(String(DEFAULT_TEMPERATURE));
  const [maxTokens, setMaxTokens] = useState(String(DEFAULT_MAX_TOKENS));
  const [dimension, setDimension] = useState("");

  const showParams = kind === "chat";
  const showDimension = kind === "embedding";

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ["model-configs", kind] });
  }

  /**
   * Shared helper: parse temperature + maxTokens strings into a defaultParams object.
   * temperature 0 은 값이다(CLE-T-GG3WPZ). 숫자가 아니거나 0~2 밖이면 기본값을 쓴다.
   * max_tokens 는 양의 정수만 쓴다. 백엔드가 호출 기본값으로 읽는 범위와 같다.
   */
  function buildParams(
    temp: string,
    tokens: string,
  ): { temperature: number; max_tokens: number } {
    const parsedTemp = parseFloat(temp);
    const parsedTokens = parseInt(tokens, 10);
    return {
      temperature:
        Number.isFinite(parsedTemp) && parsedTemp >= 0 && parsedTemp <= 2
          ? parsedTemp
          : DEFAULT_TEMPERATURE,
      max_tokens: parsedTokens > 0 ? parsedTokens : DEFAULT_MAX_TOKENS,
    };
  }

  const createMutation = useMutation({
    mutationFn: () =>
      modelConfigsApi.create({
        kind,
        provider,
        name,
        apiKey: apiKey || undefined,
        baseUrl: baseUrl || undefined,
        defaultModel: model,
        defaultParams: showParams ? buildParams(temperature, maxTokens) : undefined,
        dimension:
          showDimension && dimension.trim()
            ? parseInt(dimension) || undefined
            : undefined,
      }),
    onSuccess: () => {
      invalidate();
      toast.success(t("models.providerAdded"));
      onClose();
    },
    onError: () => toast.error(t("models.providerAddFailed")),
  });

  const updateMutation = useMutation({
    mutationFn: (payload: { id: string; data: ModelConfigUpdatePayload }) =>
      modelConfigsApi.update(payload.id, payload.data),
    onSuccess: () => {
      invalidate();
      toast.success(t("models.providerUpdated"));
      onClose();
    },
    onError: () => toast.error(t("models.providerUpdateFailed")),
  });

  const [pendingUpdate, setPendingUpdate] =
    useState<PendingConfigUpdate | null>(null);

  // 저장을 눌렀을 때만 조회하므로 query 가 아니라 mutation 으로 부른다.
  const usageCheck = useMutation({
    mutationFn: (id: string) => modelConfigsApi.usages(id),
  });

  /**
   * 절차집이 쓰는 설정이면 확인 창을 띄우고 아니면 바로 저장한다. 목록을 받지 못해도 저장을 막지 않고 확인 창에서
   * 그 사실을 알린다. 근거: NERV `CLE-AI-MODELS` REQ-MODELS-039.
   */
  function updateAfterUsageCheck(
    update: Omit<PendingConfigUpdate, "usages">,
  ) {
    usageCheck.mutate(update.id, {
      onSuccess: (usages) => {
        if (usages.length > 0) {
          setPendingUpdate({ ...update, usages });
        } else {
          updateMutation.mutate({ id: update.id, data: update.data });
        }
      },
      onError: () => setPendingUpdate({ ...update, usages: null }),
    });
  }

  function confirmPendingUpdate() {
    if (!pendingUpdate) return;
    updateMutation.mutate({ id: pendingUpdate.id, data: pendingUpdate.data });
    setPendingUpdate(null);
  }

  function discardPendingUpdate() {
    // reset 하면 진행 중이던 조회의 콜백이 불리지 않는다.
    usageCheck.reset();
    setPendingUpdate(null);
  }

  /** config 로 폼을 채운다 (null = 신규 빈 폼). */
  function openFor(config: ModelConfigData | null) {
    setProvider(config?.provider ?? "");
    setName(config?.name ?? "");
    setApiKey("");
    setBaseUrl(config?.baseUrl ?? "");
    setModel(config?.defaultModel ?? "");
    setTemperature(
      String((config?.defaultParams?.temperature as number | undefined) ?? DEFAULT_TEMPERATURE),
    );
    setMaxTokens(
      String((config?.defaultParams?.max_tokens as number | undefined) ?? DEFAULT_MAX_TOKENS),
    );
    setDimension(config?.dimension != null ? String(config.dimension) : "");
  }

  function handleSave() {
    const error = validateModelConfigForm(
      { provider, name, apiKey, baseUrl, model, isEdit: !!editId },
      kind,
    );
    if (error) {
      toast.error(t(error));
      return;
    }

    if (editId) {
      const payload: ModelConfigUpdatePayload = {
        provider,
        name,
        defaultModel: model,
        baseUrl: baseUrl || undefined,
      };
      if (showParams) {
        payload.defaultParams = buildParams(temperature, maxTokens);
      }
      if (showDimension && dimension.trim()) {
        payload.dimension = parseInt(dimension) || undefined;
      }
      if (apiKey.trim()) payload.apiKey = apiKey;
      const change =
        editConfig?.kind === "embedding"
          ? detectEmbeddingConfigChange(editConfig, payload)
          : null;
      if (change) {
        updateAfterUsageCheck({ id: editId, data: payload, change });
      } else {
        updateMutation.mutate({ id: editId, data: payload });
      }
    } else {
      createMutation.mutate();
    }
  }

  const isPending =
    createMutation.isPending ||
    updateMutation.isPending ||
    usageCheck.isPending;

  return {
    editId,
    // field values + setters
    provider,
    setProvider,
    name,
    setName,
    apiKey,
    setApiKey,
    baseUrl,
    setBaseUrl,
    model,
    setModel,
    temperature,
    setTemperature,
    maxTokens,
    setMaxTokens,
    dimension,
    setDimension,
    // derived flags
    showParams,
    showDimension,
    // actions
    openFor,
    handleSave,
    isPending,
    pendingUpdate,
    confirmPendingUpdate,
    discardPendingUpdate,
  };
}
