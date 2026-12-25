"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import axios from "axios";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { LlmConfigSelector } from "@/components/llm-config/llm-config-selector";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { extractApiDetails, type ApiErrorBody } from "@/lib/api/errors";
import {
  PROCEDURE_BOOK_ERROR_CODES,
  procedureBooksApi,
  procedureBookVersionsQueryKey,
  type ProcedureBookCheckResult,
} from "@/lib/api/procedure-books";
import {
  SOP_SCENARIO_ERROR_CODES,
  SOP_SCENARIO_RUN_SCENARIO_LIMIT,
  SOP_SCENARIO_RUN_TURN_LIMIT,
} from "@/lib/api/sop-scenarios";
import { useT, type TranslationKey } from "@/lib/i18n";
import { isRecord } from "./definition-model";
import { Notice } from "./notice";
import { readProcedureBookError } from "./procedure-book-errors";
import { countSelection } from "./scenario-model";
import { useStartScenarioRun } from "./use-sop-scenarios";

/** 대상으로 고를 승인 버전 수. 서버의 페이지 상한이고 새 버전부터 보인다. */
const VERSION_PAGE = { page: 1, limit: 100 };

/** 돌릴 시나리오와 그 시나리오의 저장된 턴 수 */
export interface ScenarioRunRequest {
  scenarios: { id: string; turnCount: number }[];
  /** 편집 화면에 저장하지 않은 시나리오 변경이 있다. */
  scenarioUnsaved: boolean;
}

interface ScenarioRunDialogProps {
  request: ScenarioRunRequest | null;
  onClose: () => void;
  bookId: string;
  draftRevision: number;
  /** 승인 버전이 하나라도 있다. */
  hasVersions: boolean;
  draftUnsaved: boolean;
  /** 새로 시작했거나 이 절차집에서 이미 돌고 있는 실행 */
  onRunning: (runId: string) => void;
  onCheckFailed: (check: ProcedureBookCheckResult | undefined) => void;
  onReload: () => void;
}

/** 실행 확인(CLE-SOP-SCENARIO 「화면」). 대상 · 모델 · 시나리오 수 · 턴 수와 비용을 보이고 요청한다. */
export function ScenarioRunDialog(props: ScenarioRunDialogProps) {
  const { request, onClose } = props;
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        {request && <ScenarioRunDialogBody {...props} request={request} />}
      </DialogContent>
    </Dialog>
  );
}

function ScenarioRunDialogBody({
  request,
  onClose,
  bookId,
  draftRevision,
  hasVersions,
  draftUnsaved,
  onRunning,
  onCheckFailed,
  onReload,
}: ScenarioRunDialogProps & { request: ScenarioRunRequest }) {
  const t = useT();
  const targetId = useId();
  /** 승인 버전 번호. 비어 있으면 초안이다. */
  const [version, setVersion] = useState("");
  const [modelConfigId, setModelConfigId] = useState("");
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(null);
  const [conflict, setConflict] = useState(false);
  const versions = useQuery({
    queryKey: procedureBookVersionsQueryKey(bookId, VERSION_PAGE),
    queryFn: () => procedureBooksApi.listVersions(bookId, VERSION_PAGE),
    enabled: hasVersions,
  });
  const start = useStartScenarioRun(bookId);
  const selection = countSelection(request.scenarios);
  const tooMany = selection.tooManyScenarios || selection.tooManyTurns;

  const handleError = (error: unknown) => {
    const { code, check } = readProcedureBookError(error);
    if (code === PROCEDURE_BOOK_ERROR_CODES.checkFailed) {
      toast.error(t("procedureBooks.scenarios.dialog.checkFailed"));
      onCheckFailed(check);
      return onClose();
    }
    if (code === SOP_SCENARIO_ERROR_CODES.runInProgress) {
      const details = axios.isAxiosError<ApiErrorBody>(error) ? extractApiDetails(error) : undefined;
      if (isRecord(details) && details.procedureBookId === bookId && typeof details.runId === "string") {
        toast.error(t("procedureBooks.scenarios.dialog.inProgress"));
        onRunning(details.runId);
        return onClose();
      }
    }
    setConflict(code === PROCEDURE_BOOK_ERROR_CODES.revisionConflict);
    setErrorKey(errorMessageKey(code));
  };
  const submit = () => {
    setErrorKey(null);
    setConflict(false);
    start.mutate(
      {
        target:
          version === ""
            ? { kind: "draft", expectedRevision: draftRevision }
            : { kind: "version", version: Number(version) },
        scenarioIds: request.scenarios.map(({ id }) => id),
        ...(modelConfigId ? { modelConfigId } : {}),
      },
      {
        onSuccess: (run) => {
          onRunning(run.id);
          onClose();
        },
        onError: handleError,
      },
    );
  };

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>{t("procedureBooks.scenarios.dialog.title")}</DialogTitle>
        <DialogDescription>{t("procedureBooks.scenarios.dialog.description")}</DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor={targetId}>{t("procedureBooks.scenarios.dialog.target")}</Label>
        <NativeSelect id={targetId} value={version} onChange={(event) => setVersion(event.target.value)}>
          <option value="">{t("procedureBooks.scenarios.dialog.targetDraft", { revision: draftRevision })}</option>
          {versions.data?.items.map((item) => (
            <option key={item.version} value={item.version}>
              {t("procedureBooks.scenarios.dialog.targetVersion", { version: item.version })}
            </option>
          ))}
        </NativeSelect>
      </div>
      <LlmConfigSelector
        label={t("procedureBooks.scenarios.dialog.model")}
        value={modelConfigId}
        onChange={setModelConfigId}
      />
      <p className="text-sm font-medium">
        {t("procedureBooks.scenarios.dialog.amount", { scenarios: selection.scenarios, turns: selection.turns })}
      </p>
      <Notice tone="info">
        <p>{t("procedureBooks.scenarios.dialog.cost")}</p>
        {version === "" && <p>{t("procedureBooks.scenarios.dialog.embeddingCost")}</p>}
      </Notice>
      {((version === "" && draftUnsaved) || request.scenarioUnsaved) && (
        <Notice tone="warning">
          {version === "" && draftUnsaved && <p>{t("procedureBooks.scenarios.dialog.draftUnsaved")}</p>}
          {request.scenarioUnsaved && <p>{t("procedureBooks.scenarios.dialog.scenarioUnsaved")}</p>}
        </Notice>
      )}
      {tooMany && (
        <Notice tone="error">
          {selection.tooManyScenarios && (
            <p>{t("procedureBooks.scenarios.dialog.tooManyScenarios", { max: SOP_SCENARIO_RUN_SCENARIO_LIMIT })}</p>
          )}
          {selection.tooManyTurns && (
            <p>{t("procedureBooks.scenarios.dialog.tooManyTurns", { max: SOP_SCENARIO_RUN_TURN_LIMIT })}</p>
          )}
        </Notice>
      )}
      {errorKey && (
        <Notice tone="error">
          <p>{t(errorKey)}</p>
          {conflict && (
            <button
              type="button"
              className="font-medium underline"
              onClick={() => {
                onReload();
                onClose();
              }}
            >
              {t("procedureBooks.detail.reload")}
            </button>
          )}
        </Notice>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button onClick={submit} disabled={tooMany || conflict || start.isPending}>
          {start.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {start.isPending
            ? t("procedureBooks.scenarios.dialog.submitting")
            : t("procedureBooks.scenarios.dialog.submit")}
        </Button>
      </DialogFooter>
    </div>
  );
}

function errorMessageKey(code: string | undefined): TranslationKey {
  switch (code) {
    case PROCEDURE_BOOK_ERROR_CODES.revisionConflict:
      return "procedureBooks.scenarios.dialog.draftConflict";
    case PROCEDURE_BOOK_ERROR_CODES.modelConfigNotFound:
      return "procedureBooks.scenarios.dialog.modelMissing";
    case SOP_SCENARIO_ERROR_CODES.runInProgress:
      return "procedureBooks.scenarios.dialog.inProgressElsewhere";
    case SOP_SCENARIO_ERROR_CODES.defaultModelMissing:
      return "procedureBooks.scenarios.dialog.defaultModelMissing";
    case SOP_SCENARIO_ERROR_CODES.notFound:
      return "procedureBooks.scenarios.dialog.targetGone";
    case SOP_SCENARIO_ERROR_CODES.validation:
      return "procedureBooks.scenarios.dialog.invalid";
    default:
      return "procedureBooks.scenarios.dialog.failed";
  }
}
