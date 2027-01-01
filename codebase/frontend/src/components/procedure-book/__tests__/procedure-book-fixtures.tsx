import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AxiosError, AxiosHeaders, type AxiosResponse } from "axios";
import { useWorkspaceStore, type WorkspaceRole } from "@/lib/stores/workspace-store";
import type {
  ProcedureBookCheckIssue,
  ProcedureBookCheckResult,
  ProcedureBookDetail,
} from "@/lib/api/procedure-books";

/** 절차집 화면 테스트가 함께 쓰는 픽스처. 테스트 파일이 아니라 vitest 가 따로 돌리지 않는다. */

export const BOOK_ID = "11111111-1111-4111-8111-111111111111";

export function makeBook(overrides: Partial<ProcedureBookDetail> = {}): ProcedureBookDetail {
  return {
    id: BOOK_ID,
    name: "CS 표준",
    description: "주문 · 배송 문의",
    templateKey: null,
    sharedTemplate: null,
    latestVersion: {
      version: 2,
      versionId: "v-2",
      approvedAt: "2026-12-01T00:00:00.000Z",
      approvedBy: { id: "u-1", name: "Kim" },
      services: ["cafe24"],
      warningCount: 1,
      embeddingModel: "text-embedding-3-small",
      needsReapproval: false,
      usesKnowledgeBase: false,
      workflowLabels: [],
    },
    hasUnapprovedChanges: true,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    updatedBy: { id: "u-1", name: "Kim" },
    draft: {
      revision: 7,
      definition: {
        formatVersion: 1,
        ontology: {
          classes: [{ id: "order", label: "주문" }],
          instances: [],
          relations: [],
          edges: [],
        },
        procedures: [
          { id: "base", label: "기본", next: ["refund"] },
          {
            id: "refund",
            label: "환불",
            entry: true,
            extends: "base",
            action: { toolId: "refund.create", type: "create" },
          },
        ],
        tools: [{ id: "refund.create", type: "create", binding: { service: "cafe24" } }],
        guides: [{ id: "policy", title: "환불 정책", body: "7일 안에 환불해요" }],
      },
    },
    embeddingConfigured: true,
    ...overrides,
  };
}

export const CHECK_WITH_ISSUES: ProcedureBookCheckResult = {
  ok: false,
  errorCount: 1,
  warningCount: 1,
  issues: [
    {
      severity: "error",
      code: "unknown-tool",
      kind: "procedure",
      target: "refund",
      path: "action.toolId",
      message: "없는 도구를 가리켜요",
    },
    {
      severity: "warning",
      code: "guide-unused",
      kind: "guide",
      target: "policy",
      message: "어디에서도 쓰지 않는 안내 문서예요",
    },
  ],
};

export const CHECK_WARNINGS_ONLY: ProcedureBookCheckResult = {
  ok: true,
  errorCount: 0,
  warningCount: 1,
  issues: [CHECK_WITH_ISSUES.issues[1]],
};

/** 서버가 일부만 실은 결과. 오류 2건 · 경고 3건 가운데 `CHECK_WITH_ISSUES` 의 두 건만 실렸다. */
export const CHECK_TRUNCATED: ProcedureBookCheckResult = { ...CHECK_WITH_ISSUES, errorCount: 2, warningCount: 3 };

/** 경고 205건 가운데 한 건만 실린 결과 */
export const CHECK_WARNINGS_TRUNCATED: ProcedureBookCheckResult = { ...CHECK_WARNINGS_ONLY, warningCount: 205 };

/** 서버가 지금 내는 모양의 항목. 영문 설명과 끼운 값을 함께 싣는다. */
export const DANGLING_NEXT: ProcedureBookCheckIssue = {
  severity: "error",
  code: "dangling-next",
  kind: "procedure",
  target: "refund",
  path: "next",
  message: "The next procedure was not found (next: '환불 접수').",
  params: { procedure: "환불 접수" },
};
/** 한국어 화면에 보이는 `DANGLING_NEXT` 의 문장 */
export const DANGLING_NEXT_KO = "다음 절차를 찾을 수 없어요 (next: '환불 접수')";

/** 끼운 값(`params`)을 싣지 않던 때 승인하면서 저장한 한국어 경고 */
export const STORED_WARNING: ProcedureBookCheckIssue = {
  severity: "warning",
  code: "unfillable-need",
  kind: "procedure",
  target: "refund",
  path: "needs.주문번호.acquire",
  message: "필수 값인데 얻을 단계가 없습니다 (needs.주문번호)",
};

export function apiError(status: number, body: unknown): AxiosError {
  const response = {
    status,
    data: body,
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
  } as AxiosResponse;
  return new AxiosError("Request failed", String(status), undefined, undefined, response);
}

export function setRole(role: WorkspaceRole) {
  useWorkspaceStore.setState({
    workspaces: [{ id: "ws-1", name: "Test", type: "team", slug: "team-1", role }],
    currentWorkspaceId: "ws-1",
    loaded: true,
  });
}

export function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

type Thunk = () => (...args: unknown[]) => unknown;

/**
 * `vi.mock("@/lib/api/procedure-books", ...)` 팩토리가 쓰는 모듈 조립. 실제 모듈에서 `procedureBooksApi` 의 지정한 메서드만
 * 목으로 바꾼다. vi.mock 은 파일 맨 위로 올라가 `const xMock = vi.fn()` 보다 먼저 실행되므로 목은 호출 때 읽도록 함수로 받는다.
 * 팩토리는 `async (importActual) => (await import("./procedure-book-fixtures")).mockProcedureBooksModule(await importActual(), { get: () => getMock })` 로 쓴다.
 * `vi.mock` 호출 자체와 `vi.fn()` 선언은 호이스팅 제약 때문에 각 테스트 파일에 남는다.
 */
export function mockProcedureBooksModule<
  M extends { procedureBooksApi: Record<string, unknown> },
>(actual: M, mocks: Record<string, Thunk>): M {
  const overrides: Record<string, unknown> = {};
  for (const [name, thunk] of Object.entries(mocks)) {
    overrides[name] = (...args: unknown[]) => thunk()(...args);
  }
  return { ...actual, procedureBooksApi: { ...actual.procedureBooksApi, ...overrides } };
}

/** `vi.mock("sonner", ...)` 팩토리가 쓰는 toast 목. 지정하지 않은 쪽은 no-op 이다. */
export function mockSonnerModule(handlers: { success?: Thunk; error?: Thunk } = {}) {
  return {
    toast: {
      success: (...args: unknown[]) => handlers.success?.()(...args),
      error: (...args: unknown[]) => handlers.error?.()(...args),
    },
  };
}

const DETAIL_PATH = `/w/team-1/procedure-books/${BOOK_ID}`;
const urlListeners = new Set<() => void>();
let historyPatched = false;

/** Next 는 `window.history.replaceState` 를 감싸 바뀐 주소를 `useSearchParams` 에 알린다. jsdom 에서도 그렇게 한다. */
function patchHistory() {
  if (historyPatched) return;
  historyPatched = true;
  const original = window.history.replaceState.bind(window.history);
  window.history.replaceState = (data, unused, url) => {
    original(data, unused, url);
    for (const listener of urlListeners) listener();
  };
}

/** 상세 화면의 주소를 바꾼다. 테스트마다 부르지 않으면 앞 테스트가 연 탭이 주소에 남는다. */
export function setDetailUrl(query = "") {
  patchHistory();
  window.history.replaceState(null, "", `${DETAIL_PATH}${query}`);
}

function subscribeUrl(listener: () => void) {
  urlListeners.add(listener);
  return () => urlListeners.delete(listener);
}

/** `vi.mock("next/navigation", ...)` 팩토리가 쓰는 상세 화면용 목. 주소는 `setDetailUrl` 로 정한다. */
export function mockDetailNavigationModule(router: { push?: Thunk } = {}) {
  patchHistory();
  return {
    useParams: () => ({ slug: "team-1", id: BOOK_ID }),
    useRouter: () => ({ push: (...args: unknown[]) => router.push?.()(...args), replace: () => {} }),
    usePathname: () => DETAIL_PATH,
    useSearchParams: () => {
      const search = useSyncExternalStore(subscribeUrl, () => window.location.search);
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
}
