import { describe, expect, it } from "vitest";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import type {
  SopScenarioActualCase,
  SopScenarioDefinition,
  SopScenarioExpect,
  SopScenarioExpectedCase,
  SopScenarioListItem,
  SopScenarioResultSummary,
  SopScenarioRun,
  SopScenarioTurnResult,
} from "@/lib/api/sop-scenarios";
import {
  cleanDefinition,
  countSelection,
  emptyToolValue,
  fillExpectation,
  finishedCount,
  fromLocalInput,
  isBooleanNeed,
  latestResult,
  needOptions,
  newScenarioDefinition,
  readFailurePath,
  resultStaleness,
  sameTurnInput,
  scenarioProblems,
  scenarioToolSpecs,
  summarizeDraftResults,
  toLocalInput,
  turnStatus,
} from "../scenario-model";

const definition = (over: Partial<SopScenarioDefinition> = {}): SopScenarioDefinition => ({
  now: "2026-12-25T10:00:00+09:00",
  customer: { verified: false },
  tools: {},
  turns: [{ input: { kind: "message", text: "주문 취소해 주세요" } }],
  ...over,
});

const actualCase = (over: Partial<SopScenarioActualCase> = {}): SopScenarioActualCase => ({
  concept: "order-cancel",
  procedure: "cancel",
  status: "awaiting_confirm",
  asks: [],
  options: [],
  collected: {},
  handoff: null,
  pendingAction: null,
  ...over,
});

const turnResult = (cases: SopScenarioActualCase[], over: Partial<SopScenarioTurnResult> = {}): SopScenarioTurnResult => ({
  input: { kind: "message", text: "주문 취소해 주세요" },
  reply: { text: "취소할까요?", cards: [], choices: [] },
  actual: { turnEnd: "awaiting_confirm", conceptNone: false, stateChanges: [], cases },
  judged: true,
  failures: [],
  toolCalls: [],
  usage: { input: 10, output: 2 },
  stop: null,
  truncated: [],
  ...over,
});

const summary = (over: Partial<SopScenarioResultSummary> = {}): SopScenarioResultSummary => ({
  id: "result-1",
  runId: "run-1",
  status: "passed",
  stopReason: null,
  target: { kind: "draft", draftRevision: 7 },
  scenarioRevision: 1,
  model: "stub",
  requestedAt: "2026-12-25T01:00:00.000Z",
  ...over,
});

const listItem = (over: Partial<SopScenarioListItem> = {}): SopScenarioListItem => ({
  id: "scenario-1",
  name: "취소",
  revision: 1,
  turnCount: 2,
  updatedBy: null,
  updatedAt: "2026-12-25T01:00:00.000Z",
  activeRunId: null,
  lastDraftResult: null,
  lastVersionResult: null,
  ...over,
});

describe("기준 시각", () => {
  it("datetime-local 값을 시간대가 붙은 같은 시각으로 바꾼다", () => {
    const iso = fromLocalInput("2026-12-25T10:30")!;
    expect(iso).toMatch(/^2026-12-25T10:30:00[+-]\d{2}:\d{2}$/);
    expect(new Date(iso).getTime()).toBe(new Date("2026-12-25T10:30").getTime());
    expect(toLocalInput(iso)).toBe("2026-12-25T10:30");
  });

  it("비었거나 읽을 수 없는 시각은 저장할 값이 없다", () => {
    expect(fromLocalInput("")).toBeNull();
    expect(fromLocalInput("어제")).toBeNull();
    expect(toLocalInput("어제")).toBe("");
  });

  it("새 시나리오는 만든 시각과 빈 메시지 턴 하나로 시작한다", () => {
    const now = new Date("2026-12-25T01:02:03.000Z");
    const created = newScenarioDefinition(now);
    expect(new Date(created.now).getTime()).toBe(now.getTime());
    expect(created.turns).toEqual([{ input: { kind: "message", text: "" } }]);
  });
});

describe("도구 규격과 빈 틀", () => {
  const book = {
    tools: [
      {
        id: "find-orders",
        type: "read",
        output: { 총건수: { kind: "number" } },
        rows: { 주문번호: { kind: "string" }, 상태: { kind: "enum", values: ["배송 준비", "배송 중"] }, 메모: { kind: "text", optional: true } },
      },
      { id: "cancel-order", type: "write", output: { 접수번호: { kind: "string" }, 환불: { kind: "boolean" } } },
      { id: "search-guides", type: "read", returns: "guides" },
      { id: "search-kb", type: "read", returns: "guides", source: "knowledge_base" },
      { id: "bound-list", type: "read", output: {}, binding: { rows: { path: "orders" } } },
    ],
  } as unknown as ProcedureBookDefinition;

  it("계약 모양에 맞는 종류와 필수 필드의 빈 값을 만든다", () => {
    const values = Object.fromEntries(scenarioToolSpecs(book).map((spec) => [spec.id, emptyToolValue(spec)]));
    expect(values).toEqual({
      "find-orders": {
        kind: "rows",
        rows: [{ 주문번호: "", 상태: "배송 준비", 메모: null }],
        output: { 총건수: 0 },
      },
      "cancel-order": { kind: "output", output: { 접수번호: "", 환불: false } },
      "search-guides": { kind: "guides", guideIds: [] },
      "search-kb": { kind: "documents", documents: [{ title: "", body: "" }] },
      "bound-list": { kind: "rows", rows: [{}] },
    });
  });
});

describe("저장 전 검사와 정리", () => {
  it("서버가 거절할 칸을 짚는다", () => {
    const problems = scenarioProblems(
      " ",
      definition({
        now: "",
        customer: { verified: true, userId: " " },
        turns: [
          { input: { kind: "message", text: " " } },
          { input: { kind: "message", text: "가".repeat(2001) } },
          { input: { kind: "choose", procedureId: "" } },
        ],
      }),
    );
    expect(problems).toEqual([
      { path: "name", code: "nameRequired" },
      { path: "now", code: "nowInvalid" },
      { path: "customer.userId", code: "userIdRequired" },
      { path: "turns[0].input.text", code: "messageRequired" },
      { path: "turns[1].input.text", code: "messageTooLong" },
      { path: "turns[2].input.procedureId", code: "procedureRequired" },
    ]);
  });

  it.each([
    ["200자", { verified: true, userId: "a".repeat(200) }, []],
    ["201자", { verified: true, userId: "a".repeat(201) }, ["userIdTooLong"]],
    // 확인된 고객을 끈 뒤에도 적어 둔 값은 함께 저장된다.
    ["확인되지 않은 고객의 201자", { verified: false, userId: "a".repeat(201) }, ["userIdTooLong"]],
  ])("회원 ID 길이를 서버와 같은 상한으로 본다: %s", (_name, customer, codes) => {
    const problems = scenarioProblems("이름", definition({ customer }));
    expect(problems).toEqual(codes.map((code) => ({ path: "customer.userId", code })));
  });

  it("지식 저장소 문서의 빈 제목과 빈 본문을 짚고 빈 목록은 둔다", () => {
    const documents = [
      { title: "배송 안내", body: "" },
      { title: " ", body: "3일 걸려요" },
    ];
    const tools: SopScenarioDefinition["tools"] = {
      kb: [
        { kind: "documents", documents: [] },
        { kind: "documents", documents },
      ],
    };
    expect(scenarioProblems("이름", definition({ tools }))).toEqual([
      { path: "tools.kb[1].documents[0].body", code: "documentBodyRequired" },
      { path: "tools.kb[1].documents[1].title", code: "documentTitleRequired" },
    ]);
  });

  it("글자 수는 코드 포인트로 세고 정의 크기는 UTF-8 바이트로 센다", () => {
    expect(scenarioProblems("이름", definition({ turns: [{ input: { kind: "message", text: "😀".repeat(2000) } }] }))).toEqual([]);
    const big = definition({ tools: { t: [{ kind: "output", output: { 본문: "가".repeat(22_000) } }] } });
    expect(scenarioProblems("이름", big)).toEqual([{ path: "", code: "definitionTooLarge" }]);
  });

  it("비워 둔 칸을 빼고 적은 기대는 그대로 둔다", () => {
    const cleaned = cleanDefinition(
      definition({
        customer: { verified: false, userId: "" },
        tools: { a: [], b: [{ kind: "guides", guideIds: [] }] },
        turns: [
          { input: { kind: "confirm", concept: "" }, expect: { cases: [], turnEnd: undefined } },
          { input: { kind: "cancel" }, expect: { conceptNone: false, cases: [{ procedure: null }] } },
        ],
      }),
    );
    expect(cleaned.customer).toEqual({ verified: false });
    expect(cleaned.tools).toEqual({ b: [{ kind: "guides", guideIds: [] }] });
    expect(cleaned.turns).toEqual([
      { input: { kind: "confirm" } },
      { input: { kind: "cancel" }, expect: { conceptNone: false, cases: [{ procedure: null }] } },
    ]);
  });

  it("끝의 빈 요청 건만 빼고 중간의 빈 요청 건은 자리를 지킨다", () => {
    const cleanedExpect = (expect: SopScenarioExpect) =>
      cleanDefinition(definition({ turns: [{ input: { kind: "confirm" }, expect }] })).turns[0].expect;
    expect(cleanedExpect({ cases: [{}] })).toBeUndefined();
    expect(cleanedExpect({ cases: [{ status: undefined }, { collected: {} }] })).toBeUndefined();
    expect(cleanedExpect({ turnEnd: "asking", cases: [{}] })).toEqual({ turnEnd: "asking" });
    expect(cleanedExpect({ cases: [{}, { status: "done" }, {}, {}] })).toEqual({ cases: [{}, { status: "done" }] });
    expect(cleanedExpect({ cases: [{ concept: null }] })).toEqual({ cases: [{ concept: null }] });
    expect(cleanedExpect({ cases: [{ asks: [] }] })).toEqual({ cases: [{ asks: [] }] });
  });

  // 서버의 `sop-scenario-definition.spec.ts` 「기대가 있는 턴」과 같은 입력이다.
  it.each<[string, SopScenarioExpectedCase, boolean]>([
    ["아무것도 적지 않음", {}, false],
    ["값이 undefined 뿐", { status: undefined }, false],
    ["받은 값이 비어 있음", { collected: {} }, false],
    ["개념만", { concept: "c" }, true],
    ["개념 없음", { concept: null }, true],
    ["되묻는 값이 없음", { asks: [] }, true],
    ["선택지가 없음", { options: [] }, true],
    ["받았는지만 봄", { collected: { 주문번호: {} } }, true],
  ])("빈 요청 건을 서버와 같게 가린다: %s", (_name, item, kept) => {
    const turns = [{ input: { kind: "confirm" as const }, expect: { cases: [{}, item, {}] } }];
    expect(cleanDefinition(definition({ turns })).turns[0].expect).toEqual(kept ? { cases: [{}, item] } : undefined);
  });
});

describe("이 결과를 기대로 (REQ-SOPSCENARIO-007)", () => {
  it("개념 · 절차 · 상태 · 턴 결과와 있는 항목만 채운다", () => {
    const filled = fillExpectation(
      turnResult([
        actualCase({
          asks: ["사유"],
          pendingAction: { toolContractId: "cancel-order" },
          collected: {
            주문번호: { value: "1001", source: "user" },
            요약: { value: "취소를 원함", source: "llm-composed" },
            목록: { value: ["a"], source: "api" },
          },
        }),
      ]),
      { conceptNone: false, cases: [{ status: "done" }] },
    );
    expect(filled).toEqual({
      expect: {
        conceptNone: false,
        turnEnd: "awaiting_confirm",
        cases: [
          {
            concept: "order-cancel",
            procedure: "cancel",
            status: "awaiting_confirm",
            asks: ["사유"],
            pendingAction: { toolContractId: "cancel-order" },
            collected: { 주문번호: { value: "1001", source: "user" } },
          },
        ],
      },
      skipped: [],
    });
  });

  it("가린 값이나 잘린 값이 든 항목은 채우지 않고 알린다", () => {
    const filled = fillExpectation(
      turnResult(
        [
          actualCase({
            asks: ["사유", "긴 이름"],
            options: ["cancel", "return"],
            collected: {
              비밀번호: { value: "***", source: "user" },
              주소: { value: "https://***@shop.test", source: "user" },
              orderToken: { value: "***", source: null },
              본문: { value: "잘린 글", source: "user" },
              주문번호: { value: "1001", source: "user" },
            },
          }),
        ],
        { truncated: ["actual.cases[0].asks[1]", "actual.cases[0].collected.본문.value", "reply.text"] },
      ),
      undefined,
    )!;
    expect(filled.expect.cases).toEqual([
      {
        concept: "order-cancel",
        procedure: "cancel",
        status: "awaiting_confirm",
        options: ["cancel", "return"],
        collected: { 주문번호: { value: "1001", source: "user" } },
      },
    ]);
    expect(filled.skipped).toEqual([
      "cases[0].asks",
      "cases[0].collected.비밀번호",
      "cases[0].collected.주소",
      "cases[0].collected.orderToken",
      "cases[0].collected.본문",
    ]);
  });

  it("요청 건 목록이 잘렸으면 적어 둔 요청 건을 그대로 둔다", () => {
    const cases = [{ status: "done" }];
    const filled = fillExpectation(turnResult([actualCase()], { truncated: ["actual.cases"] }), { cases })!;
    expect(filled.expect).toEqual({ cases, turnEnd: "awaiting_confirm" });
    expect(filled.skipped).toEqual(["cases"]);
  });

  it("같은 개념의 요청 건이 겹치면 뒤의 것은 개념을 비워 차례로 찾게 한다", () => {
    const filled = fillExpectation(turnResult([actualCase(), actualCase({ status: "done" })]), undefined)!;
    expect(filled.expect.cases!.map(({ concept, status }) => [concept, status])).toEqual([
      ["order-cancel", "awaiting_confirm"],
      [undefined, "done"],
    ]);
  });

  it("실제 결과가 없는 턴은 채울 것이 없다", () => {
    expect(fillExpectation(turnResult([], { actual: null }), undefined)).toBeNull();
    expect(fillExpectation(turnResult([], { actual: null, truncated: ["actual"] }), undefined)).toBeNull();
  });

  it("턴의 판정은 멈춤과 다른 항목을 먼저 본다. 다른 항목이 너무 커서 빠진 턴도 기대와 다른 것이다", () => {
    const failures = [{ path: "turnEnd", expected: "answered", actual: "asking" }];
    expect(turnStatus(turnResult([]))).toBe("passed");
    expect(turnStatus(turnResult([], { judged: false }))).toBe("unjudged");
    expect(turnStatus(turnResult([], { failures }))).toBe("failed");
    expect(turnStatus(turnResult([], { judged: false, failures }))).toBe("failed");
    expect(turnStatus(turnResult([], { judged: false, stop: { reason: "model_error" } }))).toBe("failed");
    expect(turnStatus(turnResult([], { failures: null, truncated: ["failures"] }))).toBe("failed");
  });

  it("결과의 턴과 입력이 같은 턴만 알아본다", () => {
    expect(sameTurnInput({ kind: "message", text: "가" }, { kind: "message", text: "가" })).toBe(true);
    expect(sameTurnInput({ kind: "message", text: "가" }, { kind: "message", text: "나" })).toBe(false);
    expect(sameTurnInput({ kind: "confirm" }, { kind: "cancel" })).toBe(false);
    expect(sameTurnInput({ kind: "confirm" }, { kind: "confirm", concept: "" })).toBe(true);
    expect(sameTurnInput({ kind: "choose", procedureId: "a" }, { kind: "choose", procedureId: "b" })).toBe(false);
    expect(sameTurnInput(undefined, { kind: "confirm" })).toBe(false);
  });
});

describe("실행과 결과", () => {
  it("고른 시나리오와 턴을 세고 상한을 넘었는지 본다", () => {
    expect(countSelection([{ turnCount: 3 }, { turnCount: 4 }])).toEqual({
      scenarios: 2,
      turns: 7,
      tooManyScenarios: false,
      tooManyTurns: false,
    });
    expect(countSelection(Array.from({ length: 21 }, () => ({ turnCount: 5 })))).toMatchObject({
      tooManyScenarios: true,
      tooManyTurns: true,
    });
    expect(countSelection(Array.from({ length: 20 }, () => ({ turnCount: 5 })))).toMatchObject({
      tooManyScenarios: false,
      tooManyTurns: false,
    });
  });

  it("돌리지 못한 시나리오는 끝난 수에 넣지 않는다", () => {
    const results = (["passed", "failed", "unjudged", "skipped", "running", "pending"] as const).map((status) => ({ status }));
    expect(finishedCount({ results } as unknown as SopScenarioRun)).toBe(3);
  });

  it("나중에 요청한 결과를 고른다", () => {
    const draft = summary({ id: "draft" });
    const version = summary({ id: "version", target: { kind: "version", version: 2 }, requestedAt: "2026-12-25T02:00:00.000Z" });
    expect(latestResult(listItem({ lastDraftResult: draft, lastVersionResult: version }))?.id).toBe("version");
    expect(latestResult(listItem({ lastDraftResult: draft }))?.id).toBe("draft");
    expect(latestResult(listItem())).toBeNull();
  });

  it("결과 뒤에 초안이나 시나리오가 바뀌었는지 가린다", () => {
    expect(resultStaleness(summary(), { draftRevision: 7, scenarioRevision: 1 })).toEqual({ draft: false, scenario: false });
    expect(resultStaleness(summary(), { draftRevision: 8, scenarioRevision: 2 })).toEqual({ draft: true, scenario: true });
    expect(
      resultStaleness(summary({ target: { kind: "version", version: 2 } }), { draftRevision: 8, scenarioRevision: 1 }),
    ).toEqual({ draft: false, scenario: false });
  });

  it("승인 대화상자에는 지금 초안으로 돌린 결과만 센다", () => {
    const items = [
      listItem({ lastDraftResult: summary() }),
      listItem({ lastDraftResult: summary({ status: "failed" }) }),
      listItem({ lastDraftResult: summary({ status: "unjudged" }) }),
      listItem({ lastDraftResult: summary({ target: { kind: "draft", draftRevision: 6 } }) }),
      listItem({ lastVersionResult: summary({ target: { kind: "version", version: 7 } }) }),
    ];
    expect(summarizeDraftResults(items, 7)).toEqual({ ran: 3, passed: 1, failed: 1, total: 5 });
  });

  it.each([
    ["turnEnd", { caseIndex: null, field: "turnEnd", name: null, part: null }],
    ["cases[1]", { caseIndex: 1, field: "case", name: null, part: null }],
    ["cases[0].status", { caseIndex: 0, field: "status", name: null, part: null }],
    ["cases[0].pendingAction.toolContractId", { caseIndex: 0, field: "pendingAction.toolContractId", name: null, part: null }],
    ["cases[0].collected.주문번호", { caseIndex: 0, field: "collected", name: "주문번호", part: null }],
    ["cases[2].collected.주문.번호.source", { caseIndex: 2, field: "collected", name: "주문.번호", part: "source" }],
  ])("기대와 다른 항목의 경로 %s 를 읽는다", (path, read) => {
    expect(readFailurePath(path)).toEqual(read);
  });
});

describe("받은 값의 후보", () => {
  const book = {
    procedures: [
      { id: "cancel", label: "취소", needs: { 주문번호: { type: { kind: "string" } }, 동의: { type: { kind: "boolean" } } } },
      { id: "exchange", label: "교환", needs: { 주문번호: { type: { kind: "string" } }, 사유: { type: { kind: "text" } } } },
    ],
  } as unknown as ProcedureBookDefinition;
  const names = (procedureId: string | null | undefined) => needOptions(book, procedureId).map(({ value }) => value);

  it("절차를 고르면 그 절차의 값만, 고르지 않으면 모든 절차의 값을 한 번씩 보인다", () => {
    expect(names("exchange")).toEqual(["주문번호", "사유"]);
    expect(names(undefined)).toEqual(["주문번호", "동의", "사유"]);
    expect(names(null)).toEqual(["주문번호", "동의", "사유"]);
  });

  it("예 · 아니요로 받는 값을 가른다", () => {
    expect(isBooleanNeed(book, "동의")).toBe(true);
    expect(isBooleanNeed(book, "주문번호")).toBe(false);
    expect(isBooleanNeed(book, "없는 값")).toBe(false);
  });
});
