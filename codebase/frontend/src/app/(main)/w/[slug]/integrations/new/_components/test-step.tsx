"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  integrationsApi,
  type ConnectionTestResult,
  type ServiceDefinition,
} from "@/lib/api/integrations";
import {
  connectionTestFailureMessage,
  unverifiedSuccessMessage,
} from "@/lib/api/integration-error-codes";
import { serverErrorMessage } from "@/lib/api/server-error-messages";
import type { TFunction } from "@/lib/i18n";
import { webhookReachedMessage } from "../../_shared/webhook-reached-message";

/** 연결 테스트가 실패 결과를 돌려준 경우. 화면 문구는 `result.code` 로 고른다. */
class ProbeFailedError extends Error {
  constructor(readonly result: ConnectionTestResult) {
    super(result.message);
  }
}

/** 요청 자체가 실패했으면 에러 봉투의 문구를 고른다(axios 의 영문 문구를 보이지 않는다). */
function testErrorMessage(err: unknown, t: TFunction): string {
  const fallback = t("integrations.validationFailed");
  if (err instanceof ProbeFailedError) {
    return connectionTestFailureMessage(err.result, t) || fallback;
  }
  return serverErrorMessage(err, t, fallback);
}

interface TestStepProps {
  service: ServiceDefinition;
  name: string;
  serviceType: string;
  authType: string;
  credentials: Record<string, unknown>;
  skipProbe: boolean;
  savedError: string | null;
  onTestError: (err: string | null) => void;
  saving: boolean;
  onBack: () => void;
  onSave: () => void;
  t: TFunction;
}

export function TestStep({
  service,
  name,
  serviceType,
  authType,
  credentials,
  skipProbe,
  savedError,
  onTestError,
  saving,
  onBack,
  onSave,
  t,
}: TestStepProps) {
  // 이 단계에 들어올 때마다 바뀌는 값. 키에 자격 증명을 넣지 않는 대신 이 값으로 앞 시도와 나눈다. 없으면 인증 단계로
  // 돌아가 값을 고쳐도 앞 값의 결과(끝난 것과 아직 도는 것)가 보인다.
  const [attempt] = useState(() => Math.random().toString(36).slice(2));
  const test = useQuery({
    queryKey: ["integrations", "preview-test", serviceType, authType, attempt],
    enabled: !skipProbe,
    refetchOnWindowFocus: false,
    // 다시 쓰지 않는 키라 결과를 남기지 않는다.
    gcTime: 0,
    // 실패도 테스트의 결과다. 다시 보내면 외부 서버를 한 번 더 부르고 사용자의 동시 실행 몫도 더 쓴다.
    retry: false,
    queryFn: async () => {
      const result = await integrationsApi.previewTest({
        serviceType,
        authType,
        credentials,
      });
      if (!result.success) {
        throw new ProbeFailedError(result);
      }
      return result;
    },
  });

  useEffect(() => {
    if (!skipProbe && test.isError) {
      onTestError(testErrorMessage(test.error, t));
    } else if (test.isSuccess) {
      onTestError(null);
    }
  }, [skipProbe, test.isError, test.isSuccess, test.error, onTestError, t]);

  const pending = !skipProbe && test.isPending;
  const failed = (!skipProbe && test.isError) || !!savedError;
  const message = savedError
    ? savedError
    : test.isError
      ? testErrorMessage(test.error, t)
      : null;
  const unverified =
    !pending && !failed && test.data
      ? unverifiedSuccessMessage(test.data, t)
      : undefined;

  return (
    <div className="space-y-6 rounded-lg border border-[hsl(var(--border))] p-6">
      <div className="flex items-center gap-3">
        {pending ? (
          <Loader2 className="h-8 w-8 animate-spin text-[hsl(var(--muted-foreground))]" />
        ) : failed ? (
          <XCircle className="h-8 w-8 text-red-500" />
        ) : unverified ? (
          <AlertTriangle className="h-8 w-8 text-amber-500" />
        ) : (
          <CheckCircle2 className="h-8 w-8 text-green-500" />
        )}
        <div>
          <h2 className="text-lg font-semibold">
            {pending
              ? t("integrations.testingCredentials")
              : failed
                ? t("integrations.validationFailed")
                : unverified
                  ? t("integrations.connectionUnverified")
                  : t("integrations.readyToSave")}
          </h2>
          <p className="text-sm text-[hsl(var(--muted-foreground))]">
            {pending
              ? t("integrations.runningProbe")
              : failed
                ? (message ?? t("integrations.checkAuthRetry"))
                : (unverified ??
                  webhookReachedMessage(
                    serviceType,
                    test.data?.statusCode,
                    t,
                  ) ??
                  t("integrations.readyMessage", {
                    service: service.name,
                    name,
                  }))}
          </p>
        </div>
      </div>

      <div className="flex justify-between">
        <Button variant="outline" onClick={onBack}>
          {t("integrations.backToAuth")}
        </Button>
        <Button onClick={onSave} disabled={saving || pending || failed}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          {t("integrations.saveIntegration")}
        </Button>
      </div>
    </div>
  );
}
