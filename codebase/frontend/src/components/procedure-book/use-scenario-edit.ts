"use client";

import { useEffect, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { extractApiDetails, type ApiErrorBody } from "@/lib/api/errors";
import { SOP_SCENARIO_ERROR_CODES, type SopScenario, type SopScenarioDefinition } from "@/lib/api/sop-scenarios";
import { useT } from "@/lib/i18n";
import { isRecord } from "./definition-model";
import { readProcedureBookError } from "./procedure-book-errors";
import {
  cleanDefinition,
  fillExpectation,
  newScenarioDefinition,
  scenarioProblems,
  type ScenarioProblem,
} from "./scenario-model";
import type { FillExpectationHandler } from "./scenario-result-view";
import { useLeaveGuard } from "./use-leave-guard";
import { useSaveScenario } from "./use-sop-scenarios";

interface EditState {
  name: string;
  definition: SopScenarioDefinition;
  /** 이 내용의 바탕이 된 저장된 revision. 새 시나리오는 0 이다. */
  revision: number;
  /** 바탕 내용. 견줘서 저장하지 않은 변경이 있는지 본다. */
  base: string;
}

const editKey = (name: string, definition: SopScenarioDefinition) =>
  JSON.stringify([name.trim(), cleanDefinition(definition)]);

function startEdit(scenario: SopScenario | null): EditState {
  const name = scenario?.name ?? "";
  const definition = scenario?.definition ?? newScenarioDefinition(new Date());
  return { name, definition, revision: scenario?.revision ?? 0, base: editKey(name, definition) };
}

export type ScenarioSaveProblem =
  | { kind: "conflict" | "limit" | "notFound" | "failed" }
  | { kind: "invalid"; fields: string };

function readSaveProblem(error: unknown): ScenarioSaveProblem {
  const { code } = readProcedureBookError(error);
  if (code === SOP_SCENARIO_ERROR_CODES.revisionConflict) return { kind: "conflict" };
  if (code === SOP_SCENARIO_ERROR_CODES.limitExceeded) return { kind: "limit" };
  if (code === SOP_SCENARIO_ERROR_CODES.notFound) return { kind: "notFound" };
  if (code !== SOP_SCENARIO_ERROR_CODES.validation) return { kind: "failed" };
  const details = axios.isAxiosError<ApiErrorBody>(error) ? extractApiDetails(error) : undefined;
  const fields = Array.isArray(details)
    ? details.flatMap((item) => (isRecord(item) && typeof item.field === "string" ? [item.field] : []))
    : [];
  return { kind: "invalid", fields: [...new Set(fields)].join(", ") };
}

interface ScenarioEditOptions {
  bookId: string;
  /** 저장된 시나리오. 새로 만드는 중이면 null 이다. */
  scenario: SopScenario | null;
  canEdit: boolean;
  onSaved: (scenarioId: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  /** 저장된 시나리오를 다시 읽는다. */
  onReload?: () => Promise<SopScenario>;
}

/** `useScenarioEdit` 가 돌려주는 편집 상태와 동작 */
export interface ScenarioEdit {
  name: string;
  definition: SopScenarioDefinition;
  /**
   * 적던 것을 버리고 저장된 시나리오로 갈아 끼울 때 오른다. 편집 폼의 key 로 써서 버린 편집이 칸에 남지 않게 한다.
   * 저장에 성공했을 때는 오르지 않는다. 폼이 다시 마운트되면 화면에만 있는 값(성공과 실패를 바꾸기 전에 적은 도구 값)이 사라진다.
   */
  generation: number;
  setName: (name: string) => void;
  setDefinition: (definition: SopScenarioDefinition) => void;
  /** 저장하지 않은 변경이 있는지 */
  dirty: boolean;
  /** 저장을 막은 문제. 저장을 누르기 전에는 비어 있다. */
  problems: readonly ScenarioProblem[];
  save: () => void;
  isSaving: boolean;
  /** 서버가 저장을 거절한 이유 */
  saveProblem: ScenarioSaveProblem | null;
  /** 적던 것을 버리고 저장된 시나리오를 다시 읽는다. */
  reload: () => Promise<void>;
  /** 「이 결과를 기대로」. 편집 중인 기대만 채우고 저장은 편집자가 한다(REQ-SOPSCENARIO-007). */
  fill: FillExpectationHandler;
}

/** 시나리오 하나의 편집 상태. 저장하지 않은 변경이 있으면 화면을 떠나기 전에 묻는다. */
export function useScenarioEdit({
  bookId,
  scenario,
  canEdit,
  onSaved,
  onDirtyChange,
  onReload,
}: ScenarioEditOptions): ScenarioEdit {
  const t = useT();
  const [edit, setEdit] = useState(() => startEdit(scenario));
  const [generation, setGeneration] = useState(0);
  const [showProblems, setShowProblems] = useState(false);
  const dirty = canEdit && editKey(edit.name, edit.definition) !== edit.base;
  const replaceEdit = (latest: SopScenario) => {
    setEdit(startEdit(latest));
    setGeneration((current) => current + 1);
  };
  // 다른 사람이 고친 내용은 적던 것이 없을 때만 바로 보인다. 적던 것이 있으면 저장할 때 충돌로 알린다.
  if (scenario && scenario.revision > edit.revision && !dirty) replaceEdit(scenario);

  useLeaveGuard(dirty, t("procedureBooks.scenarios.leavePage"));
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const request = useSaveScenario(bookId, (saved) => {
    setEdit(startEdit(saved));
    setShowProblems(false);
    onSaved(saved.id);
  });
  const problems = scenarioProblems(edit.name, edit.definition);

  const save = () => {
    setShowProblems(true);
    if (problems.length > 0) return;
    request.mutate({
      scenarioId: scenario?.id ?? null,
      revision: edit.revision,
      name: edit.name.trim(),
      definition: cleanDefinition(edit.definition),
    });
  };
  const reload = async () => {
    try {
      const latest = await onReload?.();
      if (latest) replaceEdit(latest);
      request.reset();
    } catch {
      toast.error(t("procedureBooks.scenarios.loadFailed"));
    }
  };
  const fill: FillExpectationHandler = (index, result) => {
    const { turns } = edit.definition;
    const filled = fillExpectation(result, turns[index]?.expect);
    if (!filled) return;
    setEdit({
      ...edit,
      definition: {
        ...edit.definition,
        turns: turns.map((turn, i) => (i === index ? { ...turn, expect: filled.expect } : turn)),
      },
    });
    toast.success(
      [
        t("procedureBooks.scenarios.result.filled", { n: index + 1 }),
        filled.skipped.length > 0 &&
          t("procedureBooks.scenarios.result.fillSkipped", { count: filled.skipped.length }),
      ]
        .filter(Boolean)
        .join(" "),
    );
  };

  return {
    name: edit.name,
    definition: edit.definition,
    generation,
    setName: (name) => setEdit((current) => ({ ...current, name })),
    setDefinition: (definition) => setEdit((current) => ({ ...current, definition })),
    dirty,
    problems: showProblems ? problems : [],
    save,
    isSaving: request.isPending,
    saveProblem: request.error ? readSaveProblem(request.error) : null,
    reload,
    fill,
  };
}
