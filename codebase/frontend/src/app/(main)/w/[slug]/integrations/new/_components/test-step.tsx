"use client";

import { useEffect, useState, type ReactNode } from "react";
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

interface ProbeView {
  icon: ReactNode;
  title: string;
  description: string;
}

/** 테스트 상태마다 보일 아이콘 · 제목 · 설명을 고른다. */
function probeView(state: {
  pending: boolean;
  failed: boolean;
  failureMessage: string | null;
  unverifiedMessage: string | undefined;
  successMessage: string;
  t: TFunction;
}): ProbeView {
  const { t } = state;
  if (state.pending) {
    return {
      icon: (
        <Loader2 className="h-8 w-8 animate-spin text-[hsl(var(--muted-foreground))]" />
      ),
      title: t("integrations.testingCredentials"),
      description: t("integrations.runningProbe"),
    };
  }
  if (state.failed) {
    return {
      icon: <XCircle className="h-8 w-8 text-red-500" />,
      title: t("integrations.validationFailed"),
      description: state.failureMessage ?? t("integrations.checkAuthRetry"),
    };
  }
  if (state.unverifiedMessage) {
    return {
      icon: <AlertTriangle className="h-8 w-8 text-amber-500" />,
      title: t("integrations.connectionUnverified"),
      description: state.unverifiedMessage,
    };
  }
  return {
    icon: <CheckCircle2 className="h-8 w-8 text-green-500" />,
    title: t("integrations.readyToSave"),
    description: state.successMessage,
  };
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
    // `["integrations"]` 로 시작하지 않는다. 저장한 뒤 그 접두로 목록을 무효화하면 이 테스트도 다시 나간다.
    queryKey: ["integration-preview-test", serviceType, authType, attempt],
    enabled: !skipProbe,
    // 화면으로 돌아오거나 네트워크가 다시 붙었다고 외부 서버를 또 부르지 않는다.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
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

  const view = probeView({
    pending,
    failed,
    failureMessage: message,
    unverifiedMessage: unverified,
    successMessage:
      webhookReachedMessage(serviceType, test.data?.statusCode, t) ??
      t("integrations.readyMessage", { service: service.name, name }),
    t,
  });

  return (
    <div className="space-y-6 rounded-lg border border-[hsl(var(--border))] p-6">
      <div className="flex items-center gap-3">
        {view.icon}
        <div>
          <h2 className="text-lg font-semibold">{view.title}</h2>
          <p className="text-sm text-[hsl(var(--muted-foreground))]">
            {view.description}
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
