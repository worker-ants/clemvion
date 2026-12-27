"use client";

import type { ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/lib/i18n";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import {
  SOP_SCENARIO_TURN_LIMIT,
  type SopScenarioDefinition,
  type SopScenarioTurn,
  type SopScenarioTurnInput,
} from "@/lib/api/sop-scenarios";
import { ToggleButton } from "./editor-parts";
import { CheckboxField, FieldRow, IdSelectField, TextField } from "./form-fields";
import { instanceOptions, procedureOptions } from "./id-candidates";
import { ScenarioExpectFields } from "./scenario-expect-fields";
import {
  fromLocalInput,
  newTurn,
  newTurnInput,
  toLocalInput,
  type ScenarioProblem,
} from "./scenario-model";
import { RemoveButton, ScenarioToolValues } from "./scenario-tool-values";

const TURN_KINDS: readonly SopScenarioTurnInput["kind"][] = ["message", "confirm", "cancel", "choose"];

interface ScenarioFormProps {
  name: string;
  definition: SopScenarioDefinition;
  onNameChange: (name: string) => void;
  onChange: (definition: SopScenarioDefinition) => void;
  /** 저장된 초안. ID 후보와 도구 규격을 읽는다. 시나리오는 저장된 초안으로 돌기 때문이다. */
  book: ProcedureBookDefinition;
  /** 칸에 보일 문제. 저장을 누르기 전에는 비어 있다. */
  problems: readonly ScenarioProblem[];
  /** 뷰어는 읽기만 한다. */
  readOnly: boolean;
}

/** 시나리오 하나를 적는 칸(CLE-SOP-SCENARIO 「화면」 편집). */
export function ScenarioForm({
  name,
  definition,
  onNameChange,
  onChange,
  book,
  problems,
  readOnly,
}: ScenarioFormProps) {
  const t = useT();
  const { customer, turns } = definition;
  const problemAt = (path: string) => {
    const found = problems.find((item) => item.path === path);
    return found ? t(`procedureBooks.scenarios.problem.${found.code}`) : null;
  };
  const userIdError = problemAt("customer.userId");
  const setTurns = (next: SopScenarioTurn[]) => onChange({ ...definition, turns: next });
  const move = (from: number, to: number) => {
    const next = [...turns];
    [next[from], next[to]] = [next[to], next[from]];
    setTurns(next);
  };

  return (
    <fieldset disabled={readOnly} className="min-w-0 space-y-6">
      <Section title={t("procedureBooks.scenarios.basics.title")}>
        <dl>
          <TextField
            label={t("procedureBooks.scenarios.basics.name")}
            path="name"
            value={name}
            error={problemAt("name")}
            onChange={onNameChange}
          />
          <FieldRow
            label={t("procedureBooks.scenarios.basics.now")}
            path="now"
            error={problemAt("now")}
            hint={t("procedureBooks.scenarios.basics.nowHint")}
          >
            {(id, describedBy) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                type="datetime-local"
                value={toLocalInput(definition.now)}
                onChange={(event) => onChange({ ...definition, now: fromLocalInput(event.target.value) ?? "" })}
                className="h-9 w-60"
              />
            )}
          </FieldRow>
          <CheckboxField
            label={t("procedureBooks.scenarios.basics.verified")}
            path="customer.verified"
            hint={t("procedureBooks.scenarios.basics.verifiedHint")}
            checked={customer.verified}
            onChange={(verified) => onChange({ ...definition, customer: { ...customer, verified } })}
          />
          {/* 확인된 고객이 아니어도 적어 둔 값은 함께 저장된다. 그 값 때문에 저장이 막히면 고칠 칸을 보인다. */}
          {(customer.verified || userIdError) && (
            <TextField
              label={t("procedureBooks.scenarios.basics.userId")}
              path="customer.userId"
              value={customer.userId}
              hint={t("procedureBooks.scenarios.basics.userIdHint")}
              error={userIdError}
              onChange={(userId) => onChange({ ...definition, customer: { ...customer, userId } })}
            />
          )}
        </dl>
      </Section>

      <Section
        title={t("procedureBooks.scenarios.turns.title")}
        hint={t("procedureBooks.scenarios.turns.hint", { max: SOP_SCENARIO_TURN_LIMIT })}
      >
        <ol className="space-y-3">
          {turns.map((turn, index) => (
            <TurnCard
              key={index}
              index={index}
              count={turns.length}
              turn={turn}
              book={book}
              error={problemAt(`turns[${index}].input.text`) ?? problemAt(`turns[${index}].input.procedureId`)}
              onChange={(next) => setTurns(turns.map((item, i) => (i === index ? next : item)))}
              onMove={(to) => move(index, to)}
              onRemove={() => setTurns(turns.filter((_, i) => i !== index))}
              readOnly={readOnly}
            />
          ))}
        </ol>
        {!readOnly && (
          <ToggleButton
            label={t("procedureBooks.scenarios.turns.add")}
            disabled={turns.length >= SOP_SCENARIO_TURN_LIMIT}
            onClick={() => setTurns([...turns, newTurn("message")])}
          />
        )}
      </Section>

      <Section title={t("procedureBooks.scenarios.tools.title")} hint={t("procedureBooks.scenarios.tools.hint")}>
        <ScenarioToolValues
          book={book}
          tools={definition.tools}
          onChange={(tools) => onChange({ ...definition, tools })}
          problemAt={problemAt}
          readOnly={readOnly}
        />
      </Section>
    </fieldset>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {hint && <p className="text-xs text-[hsl(var(--muted-foreground))]">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function TurnCard({
  index,
  count,
  turn,
  book,
  error,
  onChange,
  onMove,
  onRemove,
  readOnly,
}: {
  index: number;
  count: number;
  turn: SopScenarioTurn;
  book: ProcedureBookDefinition;
  error: string | null;
  onChange: (turn: SopScenarioTurn) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
  readOnly: boolean;
}) {
  const t = useT();
  const n = index + 1;
  const { input } = turn;
  const path = `turns[${index}]`;
  const setInput = (next: SopScenarioTurnInput) => onChange({ ...turn, input: next });
  const expected = countExpected(turn);
  return (
    <li className="rounded-md border border-[hsl(var(--border))] p-3">
      <section aria-label={t("procedureBooks.scenarios.turns.item", { n })}>
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-medium">{t("procedureBooks.scenarios.turns.item", { n })}</h4>
          {!readOnly && (
            <div className="flex">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={index === 0}
                aria-label={t("procedureBooks.scenarios.turns.up", { n })}
                onClick={() => onMove(index - 1)}
              >
                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={index === count - 1}
                aria-label={t("procedureBooks.scenarios.turns.down", { n })}
                onClick={() => onMove(index + 1)}
              >
                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              {count > 1 && (
                <RemoveButton label={t("procedureBooks.scenarios.turns.remove", { n })} onClick={onRemove} />
              )}
            </div>
          )}
        </div>
        <dl>
          <IdSelectField
            label={t("procedureBooks.scenarios.turns.kind")}
            path={`${path}.input.kind`}
            value={input.kind}
            options={TURN_KINDS.map((kind) => ({
              value: kind,
              label: t(`procedureBooks.scenarios.turns.kinds.${kind}`),
            }))}
            onChange={(kind) => setInput(newTurnInput(kind as SopScenarioTurnInput["kind"]))}
          />
          {input.kind === "message" && (
            <TextField
              label={t("procedureBooks.scenarios.turns.text")}
              path={`${path}.input.text`}
              value={input.text}
              multiline
              error={error}
              onChange={(text) => setInput({ kind: "message", text })}
            />
          )}
          {input.kind === "choose" && (
            <IdSelectField
              label={t("procedureBooks.scenarios.turns.procedure")}
              path={`${path}.input.procedureId`}
              value={input.procedureId}
              options={procedureOptions(book)}
              error={error}
              unknownError={t("procedureBooks.scenarios.unknownId")}
              onChange={(procedureId) => setInput({ ...input, procedureId: procedureId ?? "" })}
            />
          )}
          {input.kind !== "message" && (
            <IdSelectField
              label={t("procedureBooks.scenarios.turns.concept")}
              path={`${path}.input.concept`}
              value={input.concept}
              options={instanceOptions(book)}
              allowEmpty
              emptyLabel={t("procedureBooks.scenarios.turns.firstCase")}
              unknownError={t("procedureBooks.scenarios.unknownId")}
              onChange={(concept) => setInput({ ...input, concept })}
            />
          )}
        </dl>
        <details className="mt-2 rounded border border-[hsl(var(--border))] p-2">
          <summary className="cursor-pointer text-xs font-medium">
            {t("procedureBooks.scenarios.expect.title")}{" "}
            <span className="ml-1.5 font-normal text-[hsl(var(--muted-foreground))]">
              {expected > 0
                ? t("procedureBooks.scenarios.expect.count", { count: expected })
                : t("procedureBooks.scenarios.expect.none")}
            </span>
          </summary>
          <div className="pt-2">
            <ScenarioExpectFields
              path={`${path}.expect`}
              book={book}
              expect={turn.expect}
              onChange={(expect) => onChange({ ...turn, expect })}
              readOnly={readOnly}
            />
          </div>
        </details>
      </section>
    </li>
  );
}

/** 적은 기대 항목의 수. 요청 건은 그 안에 적은 항목마다 센다. */
function countExpected(turn: SopScenarioTurn): number {
  const { cases = [], ...rest } = turn.expect ?? {};
  const filled = (value: object) => Object.values(value).filter((item) => item !== undefined).length;
  return filled(rest) + cases.reduce((sum, item) => sum + filled(item), 0);
}
