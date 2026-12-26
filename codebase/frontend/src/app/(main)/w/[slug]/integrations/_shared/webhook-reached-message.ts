import type { TFunction } from "@/lib/i18n";

/**
 * 웹훅 연결 테스트가 서버에 닿았을 때의 안내. 웹훅은 어떤 상태 코드든 성공이라 받은 코드와 확인하지 않은 것을 함께 알린다.
 * 다른 서비스의 결과면 `undefined` 다. 부르는 화면이 자기 성공 문구를 쓴다.
 */
export function webhookReachedMessage(
  serviceType: string,
  statusCode: number | undefined,
  t: TFunction,
): string | undefined {
  return serviceType === "webhook" && statusCode !== undefined
    ? t("integrations.webhookReached", { status: statusCode })
    : undefined;
}
