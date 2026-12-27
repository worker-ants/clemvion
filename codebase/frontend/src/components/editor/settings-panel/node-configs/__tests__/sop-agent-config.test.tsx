// SOP 에이전트 노드 설정 패널. 화면 구성과 동작의 기준은 NERV CLE-NODE-SOP-CONFIG
// 「설정 화면」과 CLE-NODE-SOP-KB(지식 저장소 묶음) · CLE-NODE-SOP-WF(워크플로우 묶음)의 「설정 화면」이다.

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";

const listBooksMock = vi.fn();
const listIntegrationsMock = vi.fn();
const listModelConfigsMock = vi.fn();
const listKnowledgeBasesMock = vi.fn();
const listWorkflowsMock = vi.fn();

vi.mock("@/lib/api/procedure-books", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/api/procedure-books")
  >("@/lib/api/procedure-books");
  return {
    ...actual,
    procedureBookOptionsQuery: {
      ...actual.procedureBookOptionsQuery,
      queryFn: () => listBooksMock(),
    },
  };
});

vi.mock("@/lib/api/integrations", () => ({
  integrationsApi: {
    list: (...args: unknown[]) => listIntegrationsMock(...args),
  },
}));

vi.mock("@/lib/api/model-configs", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/api/model-configs")
  >("@/lib/api/model-configs");
  return {
    ...actual,
    modelConfigsApi: {
      list: (...args: unknown[]) => listModelConfigsMock(...args),
    },
  };
});

vi.mock("@/lib/api/knowledge-bases", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/api/knowledge-bases")
  >("@/lib/api/knowledge-bases");
  return {
    ...actual,
    knowledgeBaseOptionsQuery: {
      ...actual.knowledgeBaseOptionsQuery,
      queryFn: () => listKnowledgeBasesMock(),
    },
  };
});

vi.mock("@/lib/api/workflows", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/workflows")>(
    "@/lib/api/workflows",
  );
  return {
    ...actual,
    workflowOptionsQuery: {
      ...actual.workflowOptionsQuery,
      queryFn: () => listWorkflowsMock(),
    },
  };
});

vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "acme" }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import {
  SopAgentConfig,
  computeAutoFilledConnections,
} from "../sop-agent-config";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useEditorStore } from "@/lib/stores/editor-store";
import { stableConfigKey } from "@/lib/stores/backend-graph-warnings";
import type { ProcedureBookSummary } from "@/lib/api/procedure-books";
import type { IntegrationDto } from "@/lib/api/integrations";

type Config = Record<string, unknown>;

const USER = { id: "u1", name: "Kim" };

function book(
  id: string,
  name: string,
  latest: {
    version: number;
    services: string[];
    usesKnowledgeBase?: boolean;
    workflowLabels?: string[];
  } | null,
): ProcedureBookSummary {
  return {
    id,
    name,
    description: null,
    templateKey: null,
    sharedTemplate: null,
    latestVersion: latest
      ? {
          version: latest.version,
          versionId: `${id}-v${latest.version}`,
          approvedAt: "2026-12-01T09:00:00.000Z",
          approvedBy: USER,
          services: latest.services,
          warningCount: 0,
          embeddingModel: "text-embedding-3-small",
          needsReapproval: false,
          usesKnowledgeBase: latest.usesKnowledgeBase ?? false,
          workflowLabels: latest.workflowLabels ?? [],
        }
      : null,
    hasUnapprovedChanges: false,
    createdAt: "2026-11-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
    updatedBy: USER,
  };
}

const CS_BOOK = book("book-cs", "Cafe24 CS", {
  version: 3,
  services: ["cafe24", "http"],
});
const DRAFT_BOOK = book("book-draft", "Draft only", null);
const NO_SERVICE_BOOK = book("book-plain", "FAQ only", {
  version: 1,
  services: [],
});

const KB_BOOK = book("book-kb", "KB book", {
  version: 2,
  services: ["cafe24"],
  usesKnowledgeBase: true,
});

const WF_BOOK = book("book-wf", "Workflow book", {
  version: 4,
  services: ["cafe24"],
  usesKnowledgeBase: true,
  workflowLabels: ["배송지 변경 가능 확인", "교환 접수"],
});

function integration(
  id: string,
  serviceType: string,
  credentials: Record<string, unknown> = {},
) {
  return {
    id,
    name: `${serviceType}-${id}`,
    serviceType,
    authType: "oauth2",
    status: "connected",
    scope: "organization",
    credentials,
  };
}

function setIntegrations(byService: Record<string, unknown[]>) {
  listIntegrationsMock.mockImplementation(
    async ({ serviceType }: { serviceType: string[] }) => ({
      data: byService[serviceType[0]] ?? [],
      pagination: { page: 1, limit: 100, totalItems: 0, totalPages: 1 },
    }),
  );
}

let latestConfig: Config = {};

function Controlled({ initial }: { initial: Config }) {
  const [config, setConfig] = useState<Config>(initial);
  return (
    <SopAgentConfig
      config={config}
      onChange={(next) => {
        latestConfig = next;
        setConfig(next);
      }}
    />
  );
}

function renderPanel(initial: Config = {}) {
  latestConfig = initial;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <Controlled initial={initial} />
    </QueryClientProvider>,
  );
}

async function bookSelect() {
  const select = (await screen.findByRole("combobox", {
    name: "절차집",
  })) as HTMLSelectElement;
  await waitFor(() =>
    expect(within(select).getAllByRole("option").length).toBeGreaterThan(1),
  );
  return select;
}

/** 서비스별 통합 목록 요청 여섯 건이 모두 끝나고 쿼리 캐시에 반영될 때까지 기다린다. */
async function integrationListsSettled() {
  await waitFor(() => expect(listIntegrationsMock).toHaveBeenCalledTimes(6));
  await act(async () => {
    await Promise.allSettled(
      listIntegrationsMock.mock.results.map((r) => r.value),
    );
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useLocaleStore.setState({ locale: "ko" });
  listBooksMock.mockResolvedValue({
    items: [CS_BOOK, DRAFT_BOOK, NO_SERVICE_BOOK],
  });
  listKnowledgeBasesMock.mockResolvedValue({ items: [] });
  listWorkflowsMock.mockResolvedValue({ items: [] });
  listModelConfigsMock.mockResolvedValue([]);
  setIntegrations({});
});

describe("SopAgentConfig — 묶음 순서", () => {
  it("절차집 · 연결 · 모델 · 고객 식별 · 한도 · 대화 넘기기 · 승인 처리 순서로 묶음을 보여요", () => {
    renderPanel();

    const titles = [
      "절차집",
      "연결",
      "모델",
      "고객 식별",
      "한도",
      "대화 넘기기",
      "승인 처리",
    ].map((title) => screen.getAllByText(title)[0]);
    for (let i = 1; i < titles.length; i += 1) {
      expect(
        titles[i - 1].compareDocumentPosition(titles[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });
});

describe("SopAgentConfig — 지식 저장소 묶음", () => {
  const KB_ID = "11111111-2222-4333-8444-555555555555";
  const kb = (id: string, name: string) => ({ id, name });
  const withKbBook = (extra: Config = {}): Config => ({
    procedureBookId: "book-kb",
    procedureBookName: "KB book",
    ...extra,
  });

  beforeEach(() => {
    listBooksMock.mockResolvedValue({ items: [CS_BOOK, DRAFT_BOOK, KB_BOOK] });
    listKnowledgeBasesMock.mockResolvedValue({
      items: [kb(KB_ID, "배송 안내"), kb("kb-2", "반품 안내")],
    });
  });

  async function kbSelect() {
    const select = (await screen.findByRole("combobox", {
      name: "지식 저장소",
    })) as HTMLSelectElement;
    await waitFor(() =>
      expect(within(select).getAllByRole("option").length).toBeGreaterThan(1),
    );
    return select;
  }

  it("지식 저장소에서 찾는 절차집이면 연결과 모델 사이에 묶음을 보여요", async () => {
    renderPanel(withKbBook());
    await kbSelect();

    const titles = ["연결", "지식 저장소", "모델"].map(
      (title) => screen.getAllByText(title)[0],
    );
    for (let i = 1; i < titles.length; i += 1) {
      expect(
        titles[i - 1].compareDocumentPosition(titles[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(
      screen.getByText(
        "고른 저장소의 모든 문서가 답변에 쓰일 수 있어요. 고객에게 보여도 되는 문서만 넣어 주세요.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "점수가 이보다 낮은 문서는 답변에 쓰지 않아요. 리랭킹을 켠 저장소에서는 리랭킹 점수와 견주고 저장소에 점수 컷이 있으면 그 값을 써요.",
      ),
    ).toBeInTheDocument();
  });

  it.each([
    ["찾는 계약이 없는 절차집", { procedureBookId: "book-cs" }],
    ["승인된 버전이 없는 절차집", { procedureBookId: "book-draft" }],
    ["찾을 수 없는 절차집", { procedureBookId: "gone" }],
    ["절차집을 고르지 않음", {}],
  ])("묶음을 숨기고 저장소 목록을 읽지 않아요: %s", async (_, config) => {
    renderPanel(config);
    await bookSelect();

    expect(
      screen.queryByRole("combobox", { name: "지식 저장소" }),
    ).not.toBeInTheDocument();
    expect(listKnowledgeBasesMock).not.toHaveBeenCalled();
  });

  it("저장소를 고르고 비울 수 있어요", async () => {
    renderPanel(withKbBook());
    const select = await kbSelect();
    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["저장소 선택", "배송 안내", "반품 안내"]);
    expect(select.value).toBe("");

    fireEvent.change(select, { target: { value: "kb-2" } });
    expect(latestConfig.knowledgeBaseId).toBe("kb-2");
    fireEvent.change(select, { target: { value: "" } });
    expect(latestConfig.knowledgeBaseId).toBe("");
  });

  it("저장소가 하나뿐이어도 저절로 채우지 않아요", async () => {
    listKnowledgeBasesMock.mockResolvedValue({ items: [kb(KB_ID, "하나")] });
    renderPanel();
    const books = await bookSelect();
    fireEvent.change(books, { target: { value: "book-kb" } });

    expect((await kbSelect()).value).toBe("");
    expect(latestConfig).not.toHaveProperty("knowledgeBaseId");
  });

  it("저장된 저장소가 목록에 없으면 ID 앞 8자에 (찾을 수 없음)을 붙여 보여요", async () => {
    listKnowledgeBasesMock.mockResolvedValue({ items: [kb("kb-2", "반품")] });
    renderPanel(withKbBook({ knowledgeBaseId: KB_ID }));
    const select = await kbSelect();

    const missing = await within(select).findByRole("option", {
      name: "11111111 (찾을 수 없음)",
    });
    expect((missing as HTMLOptionElement).value).toBe(KB_ID);
    expect(select.value).toBe(KB_ID);
  });

  it("저장소가 하나도 없으면 안내와 지식 저장소 화면 링크를 보여요", async () => {
    listKnowledgeBasesMock.mockResolvedValue({ items: [] });
    renderPanel(withKbBook());

    expect(
      await screen.findByText("아직 지식 저장소가 없어요"),
    ).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "지식 저장소 화면 열기" });
    expect(link.getAttribute("href")).toBe("/w/acme/knowledge-bases");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("저장소 목록을 읽지 못하면 알리고 저장된 값을 (찾을 수 없음)으로 보이지 않아요", async () => {
    listKnowledgeBasesMock.mockRejectedValue(new Error("boom"));
    renderPanel(withKbBook({ knowledgeBaseId: KB_ID }));

    expect(
      await screen.findByText("지식 저장소 목록을 불러오지 못했어요"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/찾을 수 없음/)).not.toBeInTheDocument();
    const select = screen.getByRole("combobox", {
      name: "지식 저장소",
    }) as HTMLSelectElement;
    expect(select.value).toBe(KB_ID);
  });

  it("유사도 임계값은 0.7 로 시작하고 0 도 그대로 저장해요", async () => {
    renderPanel(withKbBook());
    await kbSelect();
    const input = screen.getByRole("spinbutton", {
      name: "유사도 임계값",
    }) as HTMLInputElement;
    expect(input.value).toBe("0.7");
    expect([input.min, input.max]).toEqual(["0", "1"]);

    fireEvent.change(input, { target: { value: "0" } });
    expect(latestConfig.ragThreshold).toBe(0);
    expect(input.value).toBe("0");
  });

  it("유사도 임계값 칸을 비우면 값을 저장하지 않고 벗어나면 0.7 을 보여요", async () => {
    renderPanel(withKbBook({ knowledgeBaseId: KB_ID, ragThreshold: 0.4 }));
    await kbSelect();
    const input = screen.getByRole("spinbutton", {
      name: "유사도 임계값",
    }) as HTMLInputElement;

    fireEvent.change(input, { target: { value: "" } });
    expect(latestConfig.ragThreshold).toBeUndefined();
    expect(input.value).toBe("");

    fireEvent.blur(input);
    expect(input.value).toBe("0.7");
    expect(latestConfig.ragThreshold).toBeUndefined();
  });

  it("유사도 임계값 칸을 비운 뒤 다시 입력하면 그 값을 저장해요", async () => {
    renderPanel(withKbBook({ knowledgeBaseId: KB_ID }));
    await kbSelect();
    const input = screen.getByRole("spinbutton", {
      name: "유사도 임계값",
    }) as HTMLInputElement;

    fireEvent.change(input, { target: { value: "" } });
    fireEvent.change(input, { target: { value: "0" } });

    expect(latestConfig.ragThreshold).toBe(0);
    expect(input.value).toBe("0");
  });

  it("절차집을 바꿔 묶음이 사라져도 저장된 두 값은 남겨요", async () => {
    renderPanel(withKbBook({ knowledgeBaseId: KB_ID, ragThreshold: 0.4 }));
    await kbSelect();
    fireEvent.change(await bookSelect(), { target: { value: "book-cs" } });

    expect(
      screen.queryByRole("combobox", { name: "지식 저장소" }),
    ).not.toBeInTheDocument();
    expect(latestConfig).toMatchObject({
      procedureBookId: "book-cs",
      knowledgeBaseId: KB_ID,
      ragThreshold: 0.4,
    });
  });
});

describe("SopAgentConfig — 워크플로우 묶음", () => {
  const WF_ID = "99999999-2222-4333-8444-555555555555";
  const wf = (id: string, name: string) => ({ id, name });
  const withWfBook = (extra: Config = {}): Config => ({
    procedureBookId: "book-wf",
    procedureBookName: "Workflow book",
    ...extra,
  });

  beforeEach(() => {
    listBooksMock.mockResolvedValue({ items: [CS_BOOK, DRAFT_BOOK, WF_BOOK] });
    listWorkflowsMock.mockResolvedValue({
      items: [wf(WF_ID, "교환 접수"), wf("wf-2", "배송지 확인")],
    });
  });

  async function workflowSelect(label: string) {
    const select = (await screen.findByRole("combobox", {
      name: label,
    })) as HTMLSelectElement;
    await waitFor(() =>
      expect(within(select).getAllByRole("option").length).toBeGreaterThan(1),
    );
    return select;
  }

  it("승인 버전의 이름표마다 칸을 하나씩 지식 저장소와 모델 사이에 보여요", async () => {
    renderPanel(withWfBook());
    const first = await workflowSelect("배송지 변경 가능 확인");
    const second = await workflowSelect("교환 접수");

    const order = [
      screen.getAllByText("연결")[0],
      screen.getAllByText("지식 저장소")[0],
      screen.getByText("워크플로우"),
      first,
      second,
      screen.getByText(
        "폼처럼 입력을 기다리는 노드가 있는 워크플로우는 부를 수 없어요. 도구 시한 안에 끝나는 워크플로우를 골라 주세요.",
      ),
      screen.getAllByText("모델")[0],
    ];
    for (let i = 1; i < order.length; i += 1) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it.each([
    ["워크플로우를 쓰지 않는 절차집", { procedureBookId: "book-cs" }],
    ["승인된 버전이 없는 절차집", { procedureBookId: "book-draft" }],
    ["찾을 수 없는 절차집", { procedureBookId: "gone" }],
    ["절차집을 고르지 않음", {}],
  ])("묶음을 숨기고 워크플로우 목록을 읽지 않아요: %s", async (_, config) => {
    renderPanel(config);
    await bookSelect();

    expect(screen.queryByText("워크플로우")).not.toBeInTheDocument();
    expect(listWorkflowsMock).not.toHaveBeenCalled();
  });

  it("이름표마다 워크플로우를 고르고 비울 수 있고 다른 이름표의 값은 그대로예요", async () => {
    renderPanel(withWfBook({ workflows: { "이전 이름표": "wf-old" } }));
    const check = await workflowSelect("배송지 변경 가능 확인");
    const exchange = await workflowSelect("교환 접수");
    expect(
      within(check)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["워크플로우 선택", "교환 접수", "배송지 확인"]);

    fireEvent.change(check, { target: { value: "wf-2" } });
    fireEvent.change(exchange, { target: { value: WF_ID } });
    expect(latestConfig.workflows).toEqual({
      "이전 이름표": "wf-old",
      "배송지 변경 가능 확인": "wf-2",
      "교환 접수": WF_ID,
    });

    fireEvent.change(check, { target: { value: "" } });
    expect(latestConfig.workflows).toEqual({
      "이전 이름표": "wf-old",
      "교환 접수": WF_ID,
    });
    expect(check.value).toBe("");
  });

  it("워크플로우가 하나뿐이고 이름이 이름표와 같아도 저절로 채우지 않아요", async () => {
    listWorkflowsMock.mockResolvedValue({ items: [wf(WF_ID, "교환 접수")] });
    renderPanel();
    fireEvent.change(await bookSelect(), { target: { value: "book-wf" } });

    expect((await workflowSelect("교환 접수")).value).toBe("");
    expect(latestConfig).not.toHaveProperty("workflows");
  });

  it("저장된 워크플로우가 목록에 없으면 ID 앞 8자에 (찾을 수 없음)을 붙여 보여요", async () => {
    listWorkflowsMock.mockResolvedValue({ items: [wf("wf-2", "배송지 확인")] });
    renderPanel(withWfBook({ workflows: { "교환 접수": WF_ID } }));
    const select = await workflowSelect("교환 접수");

    const missing = await within(select).findByRole("option", {
      name: "99999999 (찾을 수 없음)",
    });
    expect((missing as HTMLOptionElement).value).toBe(WF_ID);
    expect(select.value).toBe(WF_ID);
    expect(latestConfig.workflows).toEqual({ "교환 접수": WF_ID });
  });

  it("객체에 원래 있는 이름과 같은 이름표도 고르지 않은 것으로 보여요", async () => {
    listBooksMock.mockResolvedValue({
      items: [
        book("book-wf", "Workflow book", {
          version: 1,
          services: [],
          workflowLabels: ["constructor"],
        }),
      ],
    });
    renderPanel(withWfBook());
    const select = await workflowSelect("constructor");
    expect(select.value).toBe("");
    expect(within(select).getAllByRole("option")).toHaveLength(3);

    fireEvent.change(select, { target: { value: "wf-2" } });
    expect(select.value).toBe("wf-2");
  });

  it("워크플로우가 하나도 없으면 안내와 워크플로우 화면 링크를 보여요", async () => {
    listWorkflowsMock.mockResolvedValue({ items: [] });
    renderPanel(withWfBook());

    expect(
      await screen.findByText("아직 워크플로우가 없어요"),
    ).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "워크플로우 화면 열기" });
    expect(link.getAttribute("href")).toBe("/w/acme/workflows");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("워크플로우 목록을 읽지 못하면 알리고 저장된 값을 (찾을 수 없음)으로 보이지 않아요", async () => {
    listWorkflowsMock.mockRejectedValue(new Error("boom"));
    renderPanel(withWfBook({ workflows: { "교환 접수": WF_ID } }));

    expect(
      await screen.findByText("워크플로우 목록을 불러오지 못했어요"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/찾을 수 없음/)).not.toBeInTheDocument();
    const select = screen.getByRole("combobox", {
      name: "교환 접수",
    }) as HTMLSelectElement;
    expect(select.value).toBe(WF_ID);
  });

  it("절차집을 바꿔 묶음이 사라져도 저장된 값은 남겨요", async () => {
    renderPanel(withWfBook({ workflows: { "교환 접수": WF_ID } }));
    await workflowSelect("교환 접수");
    fireEvent.change(await bookSelect(), { target: { value: "book-cs" } });

    expect(
      screen.queryByRole("combobox", { name: "교환 접수" }),
    ).not.toBeInTheDocument();
    expect(latestConfig).toMatchObject({
      procedureBookId: "book-cs",
      workflows: { "교환 접수": WF_ID },
    });
  });
});

describe("SopAgentConfig — 절차집 묶음", () => {
  // 끝 페이지까지 이름순으로 읽는지는 `lib/api/__tests__/procedure-books.test.ts` 가 본다.
  it("절차집 목록을 받은 순서대로 모두 보여요", async () => {
    renderPanel();
    const select = await bookSelect();

    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => (option as HTMLOptionElement).value),
    ).toEqual(["", CS_BOOK.id, DRAFT_BOOK.id, NO_SERVICE_BOOK.id]);
  });

  it("절차집을 고르면 id 와 이름을 함께 저장해요", async () => {
    renderPanel();
    const select = await bookSelect();

    fireEvent.change(select, { target: { value: "book-cs" } });

    expect(latestConfig.procedureBookId).toBe("book-cs");
    expect(latestConfig.procedureBookName).toBe("Cafe24 CS");
  });

  it("고른 절차집의 최신 승인 버전을 보여요", async () => {
    renderPanel({ procedureBookId: "book-cs", procedureBookName: "Cafe24 CS" });

    expect(
      await screen.findByText(/^최신 승인 버전 v3 · .*2026/),
    ).toBeInTheDocument();
  });

  it("고른 절차집을 절차집 화면에서 새 탭으로 여는 링크를 보여요", async () => {
    renderPanel({ procedureBookId: "book-cs", procedureBookName: "Cafe24 CS" });

    const link = await screen.findByRole("link", { name: "절차집 화면에서 열기" });
    expect(link.getAttribute("href")).toBe("/w/acme/procedure-books/book-cs");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("절차집을 찾을 수 없으면 편집 링크를 숨겨요", async () => {
    renderPanel({ procedureBookId: "gone", procedureBookName: "Old book" });
    await bookSelect();

    expect(
      screen.queryByRole("link", { name: "절차집 화면에서 열기" }),
    ).not.toBeInTheDocument();
  });

  it("절차집을 고르지 않았으면 편집 링크를 숨겨요", async () => {
    renderPanel({ procedureBookId: "" });
    await bookSelect();

    expect(
      screen.queryByRole("link", { name: "절차집 화면에서 열기" }),
    ).not.toBeInTheDocument();
  });

  it("목록을 불러오는 동안에는 저장된 절차집의 편집 링크를 그대로 보여요", async () => {
    // 목록이 오기 전에는 절차집이 지워졌는지 알 수 없다. 저장된 선택을 믿고 링크를 두고, 목록이 와서
    // 찾을 수 없다고 판정되면 그때 숨긴다(위 「찾을 수 없으면」 케이스).
    listBooksMock.mockReturnValue(new Promise(() => {}));
    renderPanel({ procedureBookId: "book-cs", procedureBookName: "Cafe24 CS" });

    const link = await screen.findByRole("link", { name: "절차집 화면에서 열기" });
    expect(link.getAttribute("href")).toBe("/w/acme/procedure-books/book-cs");
  });

  it("승인된 버전이 없으면 그렇다고 알리고 연결 묶음은 승인을 안내해요", async () => {
    renderPanel({
      procedureBookId: "book-draft",
      procedureBookName: "Draft only",
    });

    expect(
      await screen.findByText("아직 승인된 버전이 없어요"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("절차집을 승인하면 필요한 연결이 보여요"),
    ).toBeInTheDocument();
  });

  it("저장한 절차집이 목록에 없으면 저장된 이름에 (찾을 수 없음)을 붙여 보여요", async () => {
    renderPanel({ procedureBookId: "gone", procedureBookName: "Old book" });
    const select = await bookSelect();

    const missing = within(select).getByRole("option", {
      name: "Old book (찾을 수 없음)",
    }) as HTMLOptionElement;
    expect(missing.value).toBe("gone");
    expect(select.value).toBe("gone");
    expect(
      screen.getByText("절차집을 찾을 수 없어서 필요한 연결을 알 수 없어요"),
    ).toBeInTheDocument();
  });

  it("절차집을 비우면 이름도 지워요", async () => {
    renderPanel({ procedureBookId: "book-cs", procedureBookName: "Cafe24 CS" });
    const select = await bookSelect();

    fireEvent.change(select, { target: { value: "" } });

    expect(latestConfig.procedureBookId).toBe("");
    expect(latestConfig).not.toHaveProperty("procedureBookName");
  });
});

describe("SopAgentConfig — 연결 묶음", () => {
  it("절차집을 고르기 전에는 연결 칸 대신 안내를 보여요", () => {
    renderPanel();

    expect(
      screen.getByText("절차집을 고르면 필요한 연결이 보여요"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("combobox", { name: "Cafe24 연결" }),
    ).not.toBeInTheDocument();
  });

  it("절차집이 쓰는 서비스 유형만 HTTP · Cafe24 · MakeShop 순서로 보여요", async () => {
    renderPanel({ procedureBookId: "book-cs", procedureBookName: "Cafe24 CS" });

    const http = await screen.findByRole("combobox", { name: "HTTP 연결" });
    const cafe24 = screen.getByRole("combobox", { name: "Cafe24 연결" });
    expect(
      http.compareDocumentPosition(cafe24) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.queryByRole("combobox", { name: "MakeShop 연결" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("기준 URL 이 있는 HTTP 통합만 보여요"),
    ).toBeInTheDocument();
  });

  it("이메일 · 웹훅 · MCP 를 쓰는 절차집이면 세 연결 칸을 차례로 보이고 하나뿐인 통합을 채워요", async () => {
    listBooksMock.mockResolvedValue({
      items: [
        book("book-notice", "알림", {
          version: 1,
          services: ["mcp", "webhook", "email"],
        }),
      ],
      page: 1,
      totalItems: 1,
      totalPages: 1,
    });
    setIntegrations({
      email: [integration("m-1", "email")],
      webhook: [integration("w-1", "webhook")],
      mcp: [integration("s-1", "mcp")],
    });
    renderPanel();
    const select = await bookSelect();
    await integrationListsSettled();
    fireEvent.change(select, { target: { value: "book-notice" } });

    const email = await screen.findByRole("combobox", { name: "이메일 연결" });
    const webhook = screen.getByRole("combobox", { name: "웹훅 연결" });
    const mcp = screen.getByRole("combobox", { name: "MCP 연결" });
    expect(
      email.compareDocumentPosition(webhook) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      webhook.compareDocumentPosition(mcp) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(latestConfig.connections).toEqual({
      email: "m-1",
      webhook: "w-1",
      mcp: "s-1",
    });
  });

  it("연결이 필요 없는 절차집이면 그렇다고 알려요", async () => {
    renderPanel({
      procedureBookId: "book-plain",
      procedureBookName: "FAQ only",
    });

    expect(
      await screen.findByText("이 절차집은 연결이 필요 없어요"),
    ).toBeInTheDocument();
  });

  it("HTTP 칸에는 기준 URL 이 있는 통합만 보여요", async () => {
    setIntegrations({
      http: [
        integration("h-base", "http", { base_url: "https://api.example.com" }),
        integration("h-blank", "http", { base_url: "  " }),
        integration("h-none", "http"),
      ],
    });
    renderPanel({ procedureBookId: "book-cs", procedureBookName: "Cafe24 CS" });

    const http = await screen.findByRole("combobox", { name: "HTTP 연결" });
    await waitFor(() =>
      expect(within(http).getAllByRole("option")).toHaveLength(2),
    );
    expect(
      (within(http).getAllByRole("option") as HTMLOptionElement[]).map(
        (o) => o.value,
      ),
    ).toEqual(["", "h-base"]);
  });

  it("절차집을 고를 때 쓸 수 있는 통합이 하나뿐인 유형은 그 통합으로 채워요", async () => {
    setIntegrations({
      cafe24: [integration("c-only", "cafe24")],
      http: [
        integration("h-1", "http", { base_url: "https://a.example.com" }),
        integration("h-2", "http", { base_url: "https://b.example.com" }),
      ],
    });
    renderPanel();
    const select = await bookSelect();
    // 서비스별 통합 목록이 먼저 도착해야 채울 수 있다.
    await integrationListsSettled();

    fireEvent.change(select, { target: { value: "book-cs" } });

    // cafe24 는 하나라 채우고, http 는 둘이라 비워 둔다.
    expect(latestConfig.connections).toEqual({ cafe24: "c-only" });
  });

  it("기준 URL 이 없는 HTTP 통합은 하나뿐이어도 채우지 않아요", async () => {
    setIntegrations({
      cafe24: [integration("c-1", "cafe24"), integration("c-2", "cafe24")],
      http: [
        integration("h-base", "http", { base_url: "https://a.example.com" }),
        integration("h-none", "http"),
      ],
    });
    renderPanel();
    const select = await bookSelect();
    await integrationListsSettled();

    fireEvent.change(select, { target: { value: "book-cs" } });

    // http 는 기준 URL 이 있는 것이 하나라 채우고, cafe24 는 둘이라 비워 둔다.
    expect(latestConfig.connections).toEqual({ http: "h-base" });
  });

  it("절차집을 바꿔도 이미 고른 연결은 지우거나 덮어쓰지 않아요", async () => {
    setIntegrations({ cafe24: [integration("c-only", "cafe24")] });
    renderPanel({
      procedureBookId: "book-plain",
      procedureBookName: "FAQ only",
      connections: { cafe24: "c-kept", makeshop: "m-kept" },
    });
    const select = await bookSelect();
    await integrationListsSettled();

    fireEvent.change(select, { target: { value: "book-cs" } });

    expect(latestConfig.connections).toEqual({
      cafe24: "c-kept",
      makeshop: "m-kept",
    });
  });

  it("통합 목록이 아직 도착하지 않았으면 절차집을 골라도 연결을 채우지 않아요", async () => {
    listIntegrationsMock.mockImplementation(() => new Promise(() => {}));
    renderPanel();
    const select = await bookSelect();
    await waitFor(() => expect(listIntegrationsMock).toHaveBeenCalledTimes(6));

    fireEvent.change(select, { target: { value: "book-cs" } });

    expect(latestConfig.procedureBookId).toBe("book-cs");
    expect(latestConfig.connections).toBeUndefined();
  });

  it("통합 목록 요청이 실패했으면 절차집을 골라도 연결을 채우지 않아요", async () => {
    listIntegrationsMock.mockRejectedValue(new Error("boom"));
    renderPanel();
    const select = await bookSelect();
    await integrationListsSettled();

    fireEvent.change(select, { target: { value: "book-cs" } });

    expect(latestConfig.procedureBookId).toBe("book-cs");
    expect(latestConfig.connections).toBeUndefined();
  });

  it("연결 칸에서 통합을 고르고 비울 수 있어요", async () => {
    setIntegrations({ cafe24: [integration("c-1", "cafe24")] });
    renderPanel({
      procedureBookId: "book-cs",
      procedureBookName: "Cafe24 CS",
      connections: { http: "h-1" },
    });
    const cafe24 = await screen.findByRole("combobox", { name: "Cafe24 연결" });
    await waitFor(() =>
      expect(within(cafe24).getAllByRole("option")).toHaveLength(2),
    );

    fireEvent.change(cafe24, { target: { value: "c-1" } });
    expect(latestConfig.connections).toEqual({ http: "h-1", cafe24: "c-1" });

    fireEvent.change(cafe24, { target: { value: "" } });
    expect(latestConfig.connections).toEqual({ http: "h-1" });
  });
});

// 권한 부족 경고는 편집기의 백엔드 전용 경고에서 온다(CLE-NODE-SOP-CONFIG 「설정 화면」,
// CLE-WF-WARN 「편집기의 백엔드 전용 경고 표시」). 경고는 저장된 노드 config 로 판정했다.
describe("SopAgentConfig — 연결 권한 부족 경고", () => {
  const NODE_ID = "sop-1";
  const SAVED: Config = {
    procedureBookId: "book-cs",
    procedureBookName: "Cafe24 CS",
    connections: { http: "h-1", cafe24: "c-1" },
  };
  const permissionWarning = (configKey = stableConfigKey(SAVED)) => ({
    ruleId: "sop_agent:connection-permission",
    severity: "warning" as const,
    nodeId: NODE_ID,
    message: "The cafe24 connection lacks permission for: order_get.",
    params: { service: "cafe24", operations: "order_get, order_update" },
    configKey,
  });

  function setEditor(
    savedConfig: Config,
    warnings: unknown[],
    selectedNodeId: string = NODE_ID,
  ) {
    useEditorStore.setState({
      selectedNodeId,
      nodes: [
        {
          id: NODE_ID,
          position: { x: 0, y: 0 },
          data: {
            type: "sop_agent",
            category: "ai",
            label: "SOP",
            config: savedConfig,
          },
        },
      ],
      backendGraphWarnings: warnings,
    } as never);
  }

  beforeEach(() => {
    setIntegrations({
      cafe24: [integration("c-1", "cafe24"), integration("c-2", "cafe24")],
    });
  });

  it("저장된 연결과 같으면 그 연결 칸 아래에 operation 목록과 함께 경고를 보여요", async () => {
    setEditor(SAVED, [permissionWarning()]);
    renderPanel(SAVED);

    const warning = await screen.findByTestId(
      "sop-connection-permission-cafe24",
    );
    expect(warning).toHaveTextContent(
      "cafe24 연결에 절차집이 쓰는 operation 의 권한이 없어요: order_get, order_update.",
    );
    expect(screen.queryByTestId("sop-connection-permission-http")).toBeNull();
  });

  it("그 연결 칸을 다른 통합으로 바꾸면 변경 저장 전이어도 숨기고 되돌리면 다시 보여요", async () => {
    setEditor(SAVED, [permissionWarning()]);
    renderPanel(SAVED);
    await screen.findByTestId("sop-connection-permission-cafe24");
    const cafe24 = await screen.findByRole("combobox", { name: "Cafe24 연결" });
    await waitFor(() =>
      expect(within(cafe24).getAllByRole("option")).toHaveLength(3),
    );

    fireEvent.change(cafe24, { target: { value: "c-2" } });
    expect(screen.queryByTestId("sop-connection-permission-cafe24")).toBeNull();

    fireEvent.change(cafe24, { target: { value: "c-1" } });
    expect(
      screen.getByTestId("sop-connection-permission-cafe24"),
    ).toBeInTheDocument();
  });

  it("노드 설정이 판정한 때와 달라졌으면 보이지 않아요", async () => {
    const changed = { ...SAVED, connections: { http: "h-1", cafe24: "c-2" } };
    setEditor(changed, [permissionWarning()]);
    renderPanel(changed);

    await screen.findByRole("combobox", { name: "Cafe24 연결" });
    expect(screen.queryByTestId("sop-connection-permission-cafe24")).toBeNull();
  });

  it("권한 부족이 아닌 그래프 경고와 다른 노드의 경고는 패널에 보이지 않아요", async () => {
    setEditor(SAVED, [
      { ...permissionWarning(), ruleId: "sop_agent:connection-missing" },
      { ...permissionWarning(), nodeId: "other" },
    ]);
    renderPanel(SAVED);

    await screen.findByRole("combobox", { name: "Cafe24 연결" });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("SopAgentConfig — 모델 묶음", () => {
  it("응답 작성용 모델 설정의 빈 값은 판단용 모델 설정을 쓴다고 보여요", async () => {
    renderPanel();

    const reply = screen.getByRole("combobox", {
      name: "응답 작성용 모델 설정",
    });
    const empty = within(reply).getAllByRole("option")[0] as HTMLOptionElement;
    expect(empty.value).toBe("");
    expect(empty.textContent).toBe("판단용 모델 설정 사용");
    expect(
      screen.getByText("비우면 판단용 모델로 답변을 써요"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "판단용 모델 설정" }),
    ).toBeInTheDocument();
  });

  it("모델 설정을 고르면 llmConfigId 와 replyLlmConfigId 에 저장해요", async () => {
    listModelConfigsMock.mockResolvedValue([
      {
        id: "mc-1",
        name: "Main",
        kind: "chat",
        provider: "openai",
        defaultModel: "gpt-4o",
        isDefault: true,
      },
    ]);
    renderPanel();
    const judge = screen.getByRole("combobox", { name: "판단용 모델 설정" });
    await waitFor(() =>
      expect(within(judge).getAllByRole("option")).toHaveLength(2),
    );

    fireEvent.change(judge, { target: { value: "mc-1" } });
    expect(latestConfig.llmConfigId).toBe("mc-1");

    const reply = screen.getByRole("combobox", {
      name: "응답 작성용 모델 설정",
    });
    fireEvent.change(reply, { target: { value: "mc-1" } });
    expect(latestConfig.replyLlmConfigId).toBe("mc-1");
  });
});

describe("SopAgentConfig — 고객 식별 묶음", () => {
  it("본인 확인 안내와 웹채팅 고객 식별 설정 링크를 보여요", () => {
    renderPanel();

    expect(
      screen.getByText(
        "웹채팅에서 검증된 회원만 본인 주문을 조회하고 바꿀 수 있어요. 검증된 회원이 없으면 누구나 쓸 수 있는 도구만 써요.",
      ),
    ).toBeInTheDocument();
    const link = screen.getByRole("link", {
      name: "웹채팅 고객 식별 설정 열기",
    });
    expect(link.getAttribute("href")).toBe("/w/acme/web-chat");
    expect(link.getAttribute("target")).toBe("_blank");
  });
});

describe("SopAgentConfig — 한도 묶음", () => {
  it("값이 없으면 스키마 기본값 10 · 30 · 30 을 보여요", () => {
    renderPanel();

    expect(
      (screen.getByLabelText("턴당 이동 한도") as HTMLInputElement).value,
    ).toBe("10");
    expect((screen.getByLabelText("최대 턴") as HTMLInputElement).value).toBe(
      "30",
    );
    expect(
      (screen.getByLabelText("도구 호출 시한(초)") as HTMLInputElement).value,
    ).toBe("30");
    expect(screen.getByText("0 이면 제한하지 않아요")).toBeInTheDocument();
  });

  it("최대 턴을 0 으로 바꿀 수 있어요", () => {
    renderPanel({ maxTurns: 30 });

    fireEvent.change(screen.getByLabelText("최대 턴"), {
      target: { value: "0" },
    });

    expect(latestConfig.maxTurns).toBe(0);
  });

  it.each([
    { label: "턴당 이동 한도", key: "maxTransitionsPerTurn", initial: 5, saved: 10 },
    { label: "최대 턴", key: "maxTurns", initial: 5, saved: 30 },
    { label: "도구 호출 시한(초)", key: "toolTimeoutSec", initial: 60, saved: 30 },
  ])("$label 칸을 비우면 기본값 $saved 을 저장해요", ({ label, key, initial, saved }) => {
    renderPanel({ [key]: initial });

    fireEvent.change(screen.getByLabelText(label), { target: { value: "" } });

    expect(latestConfig[key]).toBe(saved);
  });
});

describe("SopAgentConfig — 대화 넘기기 묶음", () => {
  const FIELDS = [
    {
      label: "범위 밖 문의를 다른 노드로 넘기기",
      key: "outOfScopePort",
      hint: "절차집에 없는 문의가 두 번 이어지면 답하지 않고 범위 밖 포트로 나가요. 답은 이어진 노드가 해요.",
    },
    {
      label: "앞 노드가 넘긴 메시지로 바로 시작하기",
      key: "carryOverMessage",
      hint: "앞 노드가 답하지 않고 넘긴 고객 메시지가 있으면 고객이 다시 적지 않아도 바로 처리해요.",
    },
  ] as const;

  it.each(FIELDS)("$label 은 값이 없으면 꺼져 있고 안내를 보여요", (field) => {
    renderPanel();

    expect(
      screen.getByRole("checkbox", { name: field.label }),
    ).not.toBeChecked();
    expect(screen.getByText(field.hint)).toBeInTheDocument();
  });

  it.each(FIELDS)("$label 을 켜고 끄면 참 · 거짓으로 저장해요", (field) => {
    renderPanel({ maxTurns: 30 });
    const box = screen.getByRole("checkbox", { name: field.label });

    fireEvent.click(box);
    expect(latestConfig).toEqual({ maxTurns: 30, [field.key]: true });

    fireEvent.click(box);
    expect(latestConfig).toEqual({ maxTurns: 30, [field.key]: false });
  });

  it("참이 아닌 값은 꺼진 것으로 보여요", () => {
    renderPanel({ outOfScopePort: "true", carryOverMessage: 1 });

    for (const { label } of FIELDS) {
      expect(screen.getByRole("checkbox", { name: label })).not.toBeChecked();
    }
  });
});

describe("SopAgentConfig — 승인 처리 묶음", () => {
  const ACTION = "승인이 필요한 요청";
  const TIMEOUT = "승인 시한(시간)";
  const ROLE = "결정할 역할";
  const WEBCHAT_NOTICE =
    "웹채팅 고객이 자리를 비우면 결과를 보지 못할 수 있어요.";

  function select(name: string): HTMLSelectElement {
    return screen.getByRole("combobox", { name }) as HTMLSelectElement;
  }

  function optionsOf(name: string): [string, string | null][] {
    return Array.from(select(name).options).map((o) => [o.value, o.textContent]);
  }

  function expectWaitFieldsHidden() {
    expect(screen.queryByLabelText(TIMEOUT)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(ROLE)).not.toBeInTheDocument();
    expect(screen.queryByText(WEBCHAT_NOTICE)).not.toBeInTheDocument();
  }

  it("값이 없으면 담당자에게 넘기기이고 시한 · 역할 · 안내를 숨겨요", () => {
    renderPanel();

    expect(select(ACTION).value).toBe("handoff");
    expect(optionsOf(ACTION)).toEqual([
      ["handoff", "담당자에게 넘기기"],
      ["wait", "승인을 받아 이어서 처리"],
    ]);
    expectWaitFieldsHidden();
  });

  it("승인을 받아 이어서 처리를 고르면 시한 24 · 편집자 이상 · 웹채팅 안내를 보여요", () => {
    renderPanel({ maxTurns: 30 });

    fireEvent.change(select(ACTION), { target: { value: "wait" } });

    expect(latestConfig).toEqual({ maxTurns: 30, approvalAction: "wait" });
    const timeout = screen.getByLabelText(TIMEOUT) as HTMLInputElement;
    expect([timeout.value, timeout.min, timeout.max]).toEqual(["24", "1", "72"]);
    expect(select(ROLE).value).toBe("editor");
    expect(optionsOf(ROLE)).toEqual([
      ["editor", "편집자 이상"],
      ["admin", "관리자 이상"],
    ]);
    expect(screen.getByText(WEBCHAT_NOTICE)).toBeInTheDocument();
  });

  it("시한과 역할을 저장하고 다시 넘기기로 바꿔도 두 값은 남겨요", () => {
    renderPanel({ approvalAction: "wait" });

    fireEvent.change(screen.getByLabelText(TIMEOUT), { target: { value: "48" } });
    fireEvent.change(select(ROLE), { target: { value: "admin" } });
    fireEvent.change(select(ACTION), { target: { value: "handoff" } });

    expect(latestConfig).toEqual({
      approvalAction: "handoff",
      approvalTimeoutHours: 48,
      approverRole: "admin",
    });
    expectWaitFieldsHidden();
  });

  it("시한 칸을 비우면 기본값 24 를 저장해요", () => {
    renderPanel({ approvalAction: "wait", approvalTimeoutHours: 48 });

    fireEvent.change(screen.getByLabelText(TIMEOUT), { target: { value: "" } });

    expect(latestConfig.approvalTimeoutHours).toBe(24);
  });

  it("모르는 값은 기본값으로 보여요", () => {
    const { unmount } = renderPanel({ approvalAction: "later" });
    expect(select(ACTION).value).toBe("handoff");
    expectWaitFieldsHidden();
    unmount();

    renderPanel({ approvalAction: "wait", approvalTimeoutHours: "48", approverRole: "owner" });
    expect((screen.getByLabelText(TIMEOUT) as HTMLInputElement).value).toBe("24");
    expect(select(ROLE).value).toBe("editor");
  });
});

describe("computeAutoFilledConnections", () => {
  // 순수 함수가 읽는 필드(id · credentials)만 쓰는 목이라 형 변환은 여기 한 곳에 둔다.
  const dto = (
    id: string,
    serviceType: string,
    credentials: Record<string, unknown> = {},
  ) => integration(id, serviceType, credentials) as unknown as IntegrationDto;
  const open = () => false;
  const c1 = dto("c-1", "cafe24");
  const c2 = dto("c-2", "cafe24");
  const h1 = dto("h-1", "http", { base_url: "https://a.example.com" });
  const h2 = dto("h-2", "http", { base_url: "https://b.example.com" });
  const hNoBase = dto("h-none", "http");

  it("쓸 수 있는 통합이 하나뿐인 유형만 채운다", () => {
    expect(
      computeAutoFilledConnections(
        CS_BOOK,
        { cafe24: [c1], http: [h1, h2] },
        open,
        {},
      ),
    ).toEqual({ cafe24: "c-1" });
  });

  it("후보 둘 중 하나가 차단이면 남은 하나로 채운다", () => {
    const blocked = (i: IntegrationDto) => i.id === "c-2";
    expect(
      computeAutoFilledConnections(CS_BOOK, { cafe24: [c1, c2] }, blocked, {}),
    ).toEqual({ cafe24: "c-1" });
  });

  it("후보가 모두 차단이면 채우지 않는다", () => {
    expect(
      computeAutoFilledConnections(CS_BOOK, { cafe24: [c1] }, () => true, {}),
    ).toEqual({});
  });

  it("이미 고른 연결은 덮어쓰지 않는다", () => {
    expect(
      computeAutoFilledConnections(CS_BOOK, { cafe24: [c1] }, open, {
        cafe24: "kept",
      }),
    ).toEqual({ cafe24: "kept" });
  });

  it("HTTP 는 기준 URL 이 있는 통합만 후보로 센다", () => {
    expect(
      computeAutoFilledConnections(CS_BOOK, { http: [hNoBase, h1] }, open, {}),
    ).toEqual({ http: "h-1" });
  });

  it("목록이 없는 유형은 건너뛴다", () => {
    expect(computeAutoFilledConnections(CS_BOOK, {}, open, {})).toEqual({});
  });
});
