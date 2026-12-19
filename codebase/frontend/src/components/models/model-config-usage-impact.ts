import type { ModelConfigData } from "@/lib/api/model-configs";

/**
 * 절차집이 쓰는 임베딩 설정에 하려는 일. 영향과 복구 방법이 같은 것끼리 묶었다.
 *
 * - `delete`: 설정 삭제
 * - `model`: 기본 모델만 변경
 * - `endpoint`: 기본 모델은 그대로 두고 프로바이더나 Base URL 을 변경
 * - `modelAndEndpoint`: 기본 모델과 프로바이더 · Base URL 을 함께 변경
 *
 * 근거: NERV `CLE-AI-MODELS` 「SOP 절차집이 쓰는 설정」.
 */
export type EmbeddingConfigChange =
  | "delete"
  | "model"
  | "endpoint"
  | "modelAndEndpoint";

type SavedConfig = Pick<
  ModelConfigData,
  "provider" | "baseUrl" | "defaultModel"
>;

/** 저장 요청에 싣는 값. `baseUrl` 이 없으면 서버가 저장된 값을 그대로 둔다. */
interface NextConfig {
  provider: string;
  baseUrl?: string;
  defaultModel: string;
}

/**
 * 저장하면 절차집 승인 버전에 영향이 갈 수 있는 변경인지 본다. 이름 · API 키 · 차원처럼 영향이 없는 값만 바꿨으면
 * null 이다.
 */
export function detectEmbeddingConfigChange(
  saved: SavedConfig,
  next: NextConfig,
): Exclude<EmbeddingConfigChange, "delete"> | null {
  const modelChanged = next.defaultModel !== saved.defaultModel;
  const endpointChanged =
    next.provider !== saved.provider ||
    (next.baseUrl !== undefined && next.baseUrl !== (saved.baseUrl ?? ""));
  if (modelChanged) return endpointChanged ? "modelAndEndpoint" : "model";
  return endpointChanged ? "endpoint" : null;
}
