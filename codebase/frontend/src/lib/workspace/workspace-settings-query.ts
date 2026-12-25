import { workspacesApi } from "@/lib/api/workspaces";

/**
 * 워크스페이스 설정 조회. 설정 화면과 통계의 기준 시간대 안내가 같은 캐시를 쓴다.
 * 설정을 저장한 뒤에는 이 `queryKey` 를 무효화한다.
 */
export function workspaceSettingsQuery(workspaceId: string) {
  return {
    queryKey: ["workspace-settings", workspaceId],
    queryFn: () => workspacesApi.getSettings(workspaceId),
  };
}
