import { describe, expect, it } from "vitest";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import type { Cafe24NodeExtras, MakeshopNodeExtras } from "@/lib/node-definitions/types";
import {
  choiceFromKey,
  choiceKey,
  choiceValue,
  contractFieldNames,
  emailRecipients,
  exampleListPaths,
  examplePaths,
  expressionRows,
  filterOperationGroups,
  findOperation,
  isKnownPath,
  issuesAt,
  mappingRows,
  operationGroups,
  ownerCheckParams,
  ownerMethods,
  pathCandidates,
  pathPlaceholders,
  pickOwnerMethod,
  putKey,
  readValue,
  rowItemPaths,
  rowsFieldCandidates,
  serviceChoices,
  serviceIssues,
  setParam,
  setRecipient,
  switchOperation,
  switchService,
} from "../binding-model";

const cafe24: Cafe24NodeExtras = {
  operationsByResource: {
    order: [
      {
        status: "supported",
        id: "returnrequests_create",
        labelKey: "cafe24.order.returnrequests_create",
        description: "Create a return request for multiple items.",
        scope: "write",
        effect: "write",
        paginated: false,
        requiredFields: ["order_id", "reason_type"],
        fields: [
          { name: "shop_no", type: "number", location: "body", required: false },
          { name: "order_id", type: "string", location: "body", required: true },
          { name: "reason_type", type: "enum", location: "body", required: true, enum: ["A", "E"] },
          { name: "items", type: "array", location: "body", required: true },
          { name: "pickup", type: "object", location: "body", required: false },
        ],
      },
      {
        status: "supported",
        id: "order_get",
        labelKey: "cafe24.order.order_get",
        description: "Retrieve an order",
        scope: "read",
        effect: "read",
        paginated: false,
        requiredFields: ["order_id"],
        fields: [
          { name: "embed", type: "string", location: "query", required: false },
          { name: "order_id", type: "string", location: "path", required: false },
        ],
        responseFields: ["order", "order.order_id", "order.member_id"],
      },
    ],
    mileage: [
      {
        status: "supported",
        id: "points_get",
        labelKey: "cafe24.mileage.points_get",
        description: "Points",
        scope: "read",
        effect: "read",
        paginated: false,
        requiredFields: [],
        fields: [],
        restrictedApproval: { level: "scope", approvalGroup: "mileage", inquiryUrl: "https://example.com" },
      },
    ],
  },
  plannedByResource: {},
};

const makeshop: MakeshopNodeExtras = {
  operationsByResource: {
    product: [
      {
        status: "supported",
        id: "product_list",
        labelKey: "makeshop.product.product_list",
        description: "List products",
        scope: "read",
        effect: "read",
        paginated: true,
        requiredFields: [],
        fields: [{ name: "page", type: "number", location: "query", required: false }],
      },
    ],
  },
};

const label = (key: string) => `L(${key})`;

describe("operationGroups", () => {
  it("리소스로 묶고 라벨 · 부수효과 · 별도 승인 · 응답 필드를 싣는다", () => {
    const groups = operationGroups(cafe24, label);
    expect(groups.map((group) => group.resource)).toEqual(["mileage", "order"]);
    const ret = findOperation(groups, "returnrequests_create");
    expect(ret).toMatchObject({ label: "L(cafe24.order.returnrequests_create)", effect: "write", restricted: false });
    expect(findOperation(groups, "points_get")?.restricted).toBe(true);
    expect(findOperation(groups, "order_get")?.responseFields).toEqual(["order", "order.order_id", "order.member_id"]);
  });

  it("MakeShop 은 응답 필드가 없고 부가 정보가 없으면 빈 목록이다", () => {
    expect(findOperation(operationGroups(makeshop, label), "product_list")?.responseFields).toBeUndefined();
    expect(operationGroups(null, label)).toEqual([]);
  });

  it("검색은 이름 · ID · 설명을 대소문자 없이 보고 빈 리소스를 뺀다", () => {
    const groups = operationGroups(cafe24, label);
    expect(filterOperationGroups(groups, "RETURN").map((group) => group.resource)).toEqual(["order"]);
    expect(filterOperationGroups(groups, "retrieve an")[0].operations.map((op) => op.id)).toEqual(["order_get"]);
    expect(filterOperationGroups(groups, "  ")).toBe(groups);
  });
});

describe("mappingRows", () => {
  const groups = operationGroups(cafe24, label);

  it("operation 입력 필드로 행을 만들고 필수 · 경로 입력을 앞에 둔다", () => {
    const rows = mappingRows(findOperation(groups, "order_get"), {});
    expect(rows.map((row) => [row.name, row.required, row.pathInput])).toEqual([
      ["order_id", true, true],
      ["embed", false, false],
    ]);
  });

  it("requiredFields 에 있는 필드도 필수이고 배열 · 객체 입력은 JSON 행이다", () => {
    const rows = mappingRows(findOperation(groups, "returnrequests_create"), {
      order_id: "$input.주문번호",
      items: [{ order_item_code: "$input.품목코드" }],
    });
    expect(rows.map((row) => row.name)).toEqual(["order_id", "reason_type", "items", "shop_no", "pickup"]);
    const items = rows.find((row) => row.name === "items")!;
    expect(items).toMatchObject({ structured: true, required: true, mapped: true, known: true });
    expect(items.value).toEqual([{ order_item_code: "$input.품목코드" }]);
    expect(rows.find((row) => row.name === "pickup")).toMatchObject({ structured: true, mapped: false });
    expect(rows.find((row) => row.name === "reason_type")?.enum).toEqual(["A", "E"]);
  });

  it("operation 에 없는 키는 목록 끝에 모르는 행으로 남긴다", () => {
    const rows = mappingRows(findOperation(groups, "order_get"), { gone: "$input.x" });
    expect(rows.at(-1)).toMatchObject({ name: "gone", known: false, mapped: true, value: "$input.x" });
  });

  it("operation 을 모르면 적힌 키만 모르는 행으로 보인다", () => {
    expect(mappingRows(undefined, { a: 1 })).toEqual([
      expect.objectContaining({ name: "a", known: false, structured: false, value: 1 }),
    ]);
  });
});

describe("값 식 읽기 · 쓰기", () => {
  it("값 식 종류를 가른다", () => {
    expect(readValue(undefined)).toEqual({ mode: "none" });
    expect(readValue("$input.주문번호")).toEqual({ mode: "input", field: "주문번호" });
    expect(readValue("$principal.userId")).toEqual({ mode: "principal" });
    expect(readValue("$$5")).toEqual({ mode: "literal", text: "$5" });
    expect(readValue("plain")).toEqual({ mode: "literal", text: "plain" });
    expect(readValue(3)).toEqual({ mode: "literal", text: "3" });
    expect(readValue(false)).toEqual({ mode: "literal", text: "false" });
  });

  it("$ 로 시작하는 리터럴은 $ 를 하나 더 붙여 저장한다", () => {
    expect(choiceValue({ mode: "literal", text: "$5" }, "string")).toBe("$$5");
    expect(choiceValue({ mode: "literal", text: "a$b" }, "string")).toBe("a$b");
  });

  it("숫자 · 불리언 필드의 리터럴은 그 형으로 저장하고 아니면 문자열로 둔다", () => {
    expect(choiceValue({ mode: "literal", text: "12" }, "number")).toBe(12);
    expect(choiceValue({ mode: "literal", text: "12a" }, "number")).toBe("12a");
    expect(choiceValue({ mode: "literal", text: "true" }, "boolean")).toBe(true);
    expect(choiceValue({ mode: "literal", text: "12" }, "string")).toBe("12");
  });

  it("계약 입력 · 고객 ID · 비움", () => {
    expect(choiceValue({ mode: "input", field: "수량" }, "number")).toBe("$input.수량");
    expect(choiceValue({ mode: "principal" }, "string")).toBe("$principal.userId");
    expect(choiceValue({ mode: "none" }, "string")).toBeUndefined();
  });

  it("setParam 은 값을 넣고 undefined 면 키를 지운다. 원본은 그대로다", () => {
    const params = { a: "1" };
    expect(setParam(params, "b", [{ x: "$input.y" }])).toEqual({ a: "1", b: [{ x: "$input.y" }] });
    expect(setParam(params, "a", undefined)).toEqual({});
    expect(params).toEqual({ a: "1" });
    expect(setParam(undefined, "a", "v")).toEqual({ a: "v" });
  });
});

describe("HTTP · 응답 경로", () => {
  it("경로 템플릿의 자리표시자를 순서대로 한 번씩 낸다", () => {
    expect(pathPlaceholders("/orders/{id}/items/{item}/{id}")).toEqual(["id", "item"]);
    expect(pathPlaceholders("/orders/{}")).toEqual([]);
  });

  it("응답 예시의 경로를 모두 내고 배열은 첫 항목을 [0] 으로 내려간다", () => {
    expect(examplePaths({ order: { id: 1, tags: ["a"] }, items: [{ code: "x" }, { qty: 2 }] })).toEqual([
      "order",
      "order.id",
      "order.tags",
      "order.tags[0]",
      "items",
      "items[0]",
      "items[0].code",
    ]);
    expect(examplePaths("text")).toEqual([]);
  });

  it("목록 경로 후보는 값이 배열인 경로다. 본문이 배열이면 빈 경로도 낸다", () => {
    expect(exampleListPaths({ data: { items: [{ tags: [] }], empty: [] }, n: 1 })).toEqual([
      "data.items",
      "data.items[0].tags",
      "data.empty",
    ]);
    expect(exampleListPaths([{ a: [1] }])).toEqual(["", "[0].a"]);
  });

  it("행 항목 경로는 목록의 모든 항목에서 모은다", () => {
    const example = { data: { items: [{ code: "x" }, { qty: 2, owner: { id: "u" } }] } };
    expect(rowItemPaths(example, "data.items")).toEqual(["code", "qty", "owner", "owner.id"]);
    expect(rowItemPaths(example, "data")).toEqual([]);
    expect(rowItemPaths([{ a: 1 }], "")).toEqual(["a"]);
  });

  it("Cafe24 응답 필드에서 행 항목 경로를 목록 경로 뒤로 잘라 낸다", () => {
    expect(rowsFieldCandidates(["orders", "orders.order_id", "orders.items.code", "other"], "orders")).toEqual([
      "order_id",
      "items.code",
    ]);
    expect(rowsFieldCandidates(["a.b"], "")).toEqual(["a.b"]);
  });

  it("목록에 있는 경로인지는 첨자를 지우고 견준다", () => {
    expect(isKnownPath("order.items[2].code", ["order.items.code"])).toBe(true);
    expect(isKnownPath("items[0].code", ["items[0].code"])).toBe(true);
    expect(isKnownPath("order.nope", ["order.items.code"])).toBe(false);
  });
});

describe("issuesAt", () => {
  const issue = (path: string | undefined): ProcedureBookCheckIssue => ({
    severity: "error",
    code: "c",
    kind: "tool",
    target: "t",
    path,
    message: path ?? "-",
  });
  const issues = [
    issue("binding.params"),
    issue("binding.params.items[0].order_item_code"),
    issue("binding.params.items"),
    issue("binding.params.item"),
    issue("binding.output.a"),
    issue(undefined),
  ];

  it("그 경로와 그 아래 경로의 항목을 모은다", () => {
    expect(issuesAt(issues, "binding.params.items").map((item) => item.path)).toEqual([
      "binding.params.items[0].order_item_code",
      "binding.params.items",
    ]);
  });

  it("잘린 경로의 항목은 칸에 붙이지 않는다", () => {
    const cut = { ...issue("binding.params.items"), pathTruncated: true as const };
    expect(issuesAt([cut], "binding.params.items")).toEqual([]);
    expect(issuesAt([cut], "binding.params")).toEqual([]);
    expect(serviceIssues([{ ...issue("binding.service"), pathTruncated: true }])).toEqual([]);
  });

  it("exact 면 그 경로만 본다", () => {
    expect(issuesAt(issues, "binding.params", true).map((item) => item.path)).toEqual(["binding.params"]);
  });
});

describe("바인딩 고치기", () => {
  const groups = operationGroups(cafe24, label);

  it("putKey 는 undefined · 빈 객체면 키를 지우고 빈 문자열은 남긴다", () => {
    expect(putKey({ a: 1, b: 2 }, "a", undefined)).toEqual({ b: 2 });
    expect(putKey({ a: 1 }, "params", {})).toEqual({ a: 1 });
    expect(putKey({}, "path", "")).toEqual({ path: "" });
  });

  it("서비스를 바꾸면 출력 · 행 · 소유자만 남기고 HTTP 는 계약 종류로 메서드를 정한다", () => {
    const before = {
      service: "cafe24",
      operation: "order_get",
      params: { order_id: "$input.x" },
      output: { a: "order.a" },
      owner: { path: "order.member_id" },
    };
    expect(switchService(before, "makeshop", "read")).toEqual({
      service: "makeshop",
      output: { a: "order.a" },
      owner: { path: "order.member_id" },
    });
    expect(switchService(undefined, "http", "read")).toEqual({ service: "http", method: "GET" });
    expect(switchService(undefined, "http", "create")).toEqual({ service: "http", method: "POST" });
    expect(switchService(before, undefined, "read")).toBeUndefined();
    expect(switchService(undefined, "email", "create")).toEqual({ service: "email" });
    expect(switchService({ service: "http", method: "POST", path: "/a", responseExample: {} }, "webhook", "create")).toEqual({ service: "webhook" });
    expect(
      switchService({ service: "mcp", operation: "a", inputSchema: {}, params: { b: "" }, responseExample: {}, output: { 번호: "id" } }, "http", "read"),
    ).toEqual({ service: "http", method: "GET", output: { 번호: "id" } });
    expect(
      switchService({ service: "workflow", operation: "a", params: { b: "" }, responseExample: {}, rows: { path: "r" }, owner: { check: "c" } }, "mcp", "read"),
    ).toEqual({ service: "mcp", rows: { path: "r" }, owner: { check: "c" } });
  });

  it("operation 을 바꾸면 새 operation 에도 있는 입력 매핑만 남긴다", () => {
    const binding = { service: "cafe24", operation: "returnrequests_create", params: { order_id: "$input.a", items: [] } };
    expect(switchOperation(binding, findOperation(groups, "order_get"), "order_get")).toEqual({
      service: "cafe24",
      operation: "order_get",
      params: { order_id: "$input.a" },
    });
    expect(switchOperation(binding, undefined, undefined)).toEqual({ service: "cafe24" });
  });

  it("사전 조회 입력은 남길 키를 지키고 같은 이름의 계약 입력으로 빈 칸을 채운다", () => {
    expect(ownerCheckParams({ 주문번호: "$input.번호", 옛것: "$input.a" }, ["주문번호", "회원"], ["회원"])).toEqual({
      주문번호: "$input.번호",
      회원: "$input.회원",
    });
    expect(ownerCheckParams(undefined, ["주문번호"], [])).toEqual({});
  });

  it("contractFieldNames 는 객체의 키만 낸다", () => {
    expect(contractFieldNames({ a: {}, b: {} })).toEqual(["a", "b"]);
    expect(contractFieldNames(["a"])).toEqual([]);
  });
});

describe("serviceIssues", () => {
  const at = (path: string, code = "c"): ProcedureBookCheckIssue => ({
    severity: "error",
    code,
    kind: "tool",
    target: "t",
    message: path,
    path,
  });

  it("MakeShop 1단계 제한 항목(계약 type · access)과 서비스 유형 항목만 고른다", () => {
    const issues = [
      at("access", "binding-owner-service"),
      at("type", "binding-write-service"),
      at("binding.service"),
      at("access", "unknown-class"),
      at("binding.owner", "binding-owner-service"),
    ];
    expect(serviceIssues(issues).map((issue) => `${issue.path}:${issue.code}`)).toEqual([
      "access:binding-owner-service",
      "type:binding-write-service",
      "binding.service:c",
    ]);
    expect(serviceIssues(undefined)).toEqual([]);
  });
});

describe("값 식 옵션 키", () => {
  it("choiceKey 와 choiceFromKey 는 서로의 역함수다", () => {
    for (const choice of [{ mode: "none" }, { mode: "input", field: "주문번호" }, { mode: "principal" }, { mode: "literal", text: "x" }] as const) {
      expect(choiceFromKey(choiceKey(choice), "x")).toEqual(choice);
    }
  });
});

describe("expressionRows", () => {
  it("알려진 이름 뒤에 모르는 키를 모르는 행으로 붙인다", () => {
    const rows = expressionRows(["a"], { b: { c: 1 }, a: "$input.x" }, () => true);
    expect(rows.map((row) => [row.name, row.known, row.mapped, row.structured])).toEqual([
      ["a", true, true, false],
      ["b", false, true, true],
    ]);
  });
});

describe("이메일 · 웹훅 · MCP · 워크플로우 바인딩", () => {
  it("읽기 계약에는 후보에 두지 않고 이미 적힌 서비스는 남긴다", () => {
    expect(serviceChoices("create", undefined)).toEqual(["cafe24", "makeshop", "http", "email", "webhook", "mcp", "workflow"]);
    expect(serviceChoices("read", undefined)).toEqual(["cafe24", "makeshop", "http", "mcp", "workflow"]);
    expect(serviceChoices("read", "email")).toEqual(["cafe24", "makeshop", "http", "email", "mcp", "workflow"]);
  });

  it("받는 주소는 한 칸도 없으면 빈 칸 하나를 보이고 칸마다 바꾸거나 뺀다", () => {
    expect(emailRecipients(undefined)).toEqual([undefined]);
    expect(emailRecipients([])).toEqual([undefined]);
    expect(emailRecipients(["a@b.co", "$input.이메일"])).toEqual(["a@b.co", "$input.이메일"]);
    expect(setRecipient([undefined], 0, "$input.이메일")).toEqual(["$input.이메일"]);
    expect(setRecipient(["a@b.co", "c@d.co"], 1, "")).toEqual(["a@b.co", ""]);
    expect(setRecipient(["a@b.co", "c@d.co"], 0, undefined)).toEqual(["c@d.co"]);
  });

  it("응답 경로 후보는 이메일이면 정해진 결과이고 웹훅 · MCP · 워크플로우면 응답 예시다", () => {
    expect(pathCandidates({ service: "email" }, undefined).output).toEqual([
      "messageId",
      "accepted",
      "accepted[0]",
      "rejected",
      "rejected[0]",
    ]);
    expect(pathCandidates({ service: "webhook", responseExample: { id: "T-1" } }, undefined).output).toEqual(["id"]);
    expect(pathCandidates({ service: "mcp", responseExample: { id: "T-1" } }, undefined).output).toEqual(["id"]);
    expect(pathCandidates({ service: "workflow", responseExample: { id: "T-1" } }, undefined).output).toEqual(["id"]);
  });
});

describe("소유자 확인 방법", () => {
  it("MakeShop 은 후보가 없고 쓰기 계약은 사전 조회만 있다", () => {
    expect(ownerMethods("makeshop", true, "")).toEqual([]);
    expect(ownerMethods("cafe24", true, "")).toEqual(["path", "check"]);
    expect(ownerMethods("cafe24", false, "")).toEqual(["check"]);
    expect(ownerMethods("cafe24", false, "path")).toEqual(["path", "check"]);
  });

  it("방법을 바꾸면 owner 를 새로 시작하고 고르지 않으면 지운다", () => {
    expect(pickOwnerMethod({ owner: { path: "a.b" } }, "path")).toEqual({ owner: { path: "a.b" } });
    expect(pickOwnerMethod({ owner: { path: "a.b" } }, "check")).toEqual({ owner: { check: "" } });
    expect(pickOwnerMethod({ service: "cafe24", owner: { check: "x" } }, "")).toEqual({ service: "cafe24" });
  });
});
