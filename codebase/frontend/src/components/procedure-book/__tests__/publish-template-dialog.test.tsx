import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type { ProcedureBookDetail } from "@/lib/api/procedure-books";
import { apiError, BOOK_ID, createWrapper, makeBook } from "./procedure-book-fixtures";
import {
  makeReceivedTemplate,
  makeReview,
  makeSharedTemplate,
  makeSharedTemplateDetail,
  neverAnswers,
  REFRESHED_KEYS,
  setWorkspaces,
  spyOnRefresh,
  TEMPLATE_ID,
} from "./shared-template-fixtures";

const toastSuccess = vi.fn();
vi.mock("sonner", async () =>
  (await import("./procedure-book-fixtures")).mockSonnerModule({ success: () => toastSuccess }),
);

const shared = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  publishReview: vi.fn(),
  publish: vi.fn(),
}));
vi.mock("@/lib/api/shared-procedure-book-templates", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/shared-procedure-book-templates")>()),
  sharedProcedureBookTemplatesApi: shared,
}));

import { PublishTemplateDialog } from "../publish-template-dialog";

const CONFLICT = "PROCEDURE_BOOK_SHARED_TEMPLATE_VERSION_CONFLICT";

async function renderDialog(book: ProcedureBookDetail = makeBook()) {
  const onOpenChange = vi.fn();
  await act(async () => {
    render(<PublishTemplateDialog open onOpenChange={onOpenChange} book={book} />, {
      wrapper: createWrapper(),
    });
  });
  return { onOpenChange };
}

const nameField = () => screen.getByLabelText("Template name");
const confirmBox = () => screen.getByRole("checkbox", { name: "I've reviewed this content" });
const publishButton = () => screen.getByRole("button", { name: "Publish" });

async function publish() {
  await act(async () => {
    fireEvent.click(publishButton());
  });
}

describe("PublishTemplateDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setWorkspaces("admin");
    shared.list.mockResolvedValue([]);
    shared.get.mockResolvedValue(makeSharedTemplateDetail());
    shared.publishReview.mockResolvedValue(makeReview());
    shared.publish.mockResolvedValue({
      template: makeSharedTemplateDetail({ publishVersion: 1 }),
      created: true,
    });
  });
  afterEach(cleanup);

  it("처음 게시하면 절차집의 이름과 설명을 채우고 확인한 승인 버전을 보내요", async () => {
    const refreshed = spyOnRefresh();
    const { onOpenChange } = await renderDialog();
    await screen.findByLabelText("Template name");

    expect(nameField()).toHaveValue("CS 표준");
    expect(screen.getByLabelText("Template description")).toHaveValue("주문 · 배송 문의");
    expect(screen.getByText(/see the name of this workspace \("본사"\)/)).toBeInTheDocument();
    expect(publishButton()).toBeDisabled();

    fireEvent.click(confirmBox());
    await publish();

    expect(shared.publish).toHaveBeenCalledWith(BOOK_ID, {
      approvedVersion: 2,
      expectedPublishVersion: null,
      name: "CS 표준",
      description: "주문 · 배송 문의",
      reviewed: true,
      addWorkspaceIds: [],
      removeWorkspaceIds: [],
    });
    expect(shared.get).not.toHaveBeenCalled();
    expect(toastSuccess).toHaveBeenCalledWith("Published as a template (published version 1)");
    expect(refreshed()).toEqual(REFRESHED_KEYS);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("처음 값은 한도로 자르고 글자의 중간에서 끊지 않아요", async () => {
    await renderDialog(
      makeBook({ name: "가".repeat(120), description: `${"나".repeat(499)}😀 뒤` }),
    );
    await screen.findByLabelText("Template name");

    expect(nameField()).toHaveValue("가".repeat(100));
    expect(screen.getByLabelText("Template description")).toHaveValue("나".repeat(499));
  });

  it("이미 게시했으면 지금 게시본의 값으로 시작하고 그 게시 버전을 보내요", async () => {
    shared.list.mockResolvedValue([makeReceivedTemplate({ id: "t-other" }), makeSharedTemplate()]);
    shared.publish.mockResolvedValue({
      template: makeSharedTemplateDetail({ publishVersion: 4 }),
      created: false,
    });
    await renderDialog();
    await screen.findByRole("heading", { name: "Publish a new template version" });

    expect(shared.get).toHaveBeenCalledWith(TEMPLATE_ID);
    expect(nameField()).toHaveValue("본사 CS 표준");
    expect(screen.getByLabelText("Template description")).toHaveValue("환불 정책까지 담았어요");

    fireEvent.change(screen.getByLabelText("Template description"), { target: { value: "  " } });
    fireEvent.click(confirmBox());
    await publish();

    expect(shared.publish).toHaveBeenCalledWith(
      BOOK_ID,
      expect.objectContaining({ expectedPublishVersion: 3, name: "본사 CS 표준", description: null }),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Published a new version (published version 4)");
  });

  it("확인할 자리를 종류별로 묶어 요소와 자리, 값을 보여 줘요", async () => {
    await renderDialog();
    const review = await screen.findByRole("region", { name: "Content to review" });

    const groups = within(review).getAllByRole("heading").map((heading) => heading.textContent);
    expect(groups).toEqual(["Guides (2)", "Procedure descriptions (1)", "HTTP bindings (1)"]);
    const http = within(review).getByRole("heading", { name: "HTTP bindings (1)" }).closest("section")!;
    expect(http).toHaveTextContent("Tool refund.create");
    expect(http).toHaveTextContent("binding.path");
    expect(http).toHaveTextContent("/refunds");
    const procedure = within(review)
      .getByRole("heading", { name: "Procedure descriptions (1)" })
      .closest("section")!;
    expect(procedure).toHaveTextContent("Procedure cancel-order");
  });

  it("화면이 모르는 종류의 자리도 빠뜨리지 않아요", async () => {
    const review = makeReview();
    shared.publishReview.mockResolvedValue({
      ...review,
      items: [
        ...review.items,
        { kind: "sms", element: { type: "tool", id: "sms.send" }, path: "text", value: "내부 번호 1234" },
      ],
    });
    await renderDialog();

    expect(await screen.findByRole("heading", { name: "Other content (1)" })).toBeInTheDocument();
    expect(screen.getByText("내부 번호 1234")).toBeInTheDocument();
  });

  it("긴 값은 접어 두고 펼칠 수 있어요", async () => {
    const long = `${"a".repeat(400)}END`;
    const lines = ["첫 줄", "둘째", "셋째", "넷째", "다섯째", "여섯째 줄"].join("\n");
    shared.publishReview.mockResolvedValue(
      makeReview({
        items: [
          { kind: "http", element: { type: "tool", id: "a" }, path: "sample", value: long },
          { kind: "guide", element: { type: "guide", id: "b" }, path: "body", value: lines },
        ],
      }),
    );
    await renderDialog();
    await screen.findByRole("region", { name: "Content to review" });

    expect(screen.queryByText(/END/)).not.toBeInTheDocument();
    expect(screen.queryByText(/여섯째 줄/)).not.toBeInTheDocument();
    const [first, second] = screen.getAllByRole("button", { name: /^Show all/ });
    expect(first).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(first);
    expect(screen.getByText(/여섯째 줄/)).toBeInTheDocument();
    expect(screen.queryByText(/END/)).not.toBeInTheDocument();
    fireEvent.click(second);
    expect(screen.getByText(/END/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Collapse" })[0]);
    expect(screen.queryByText(/여섯째 줄/)).not.toBeInTheDocument();
  });

  it("공유 대상 후보는 내가 편집자 이상인 다른 워크스페이스예요", async () => {
    await renderDialog();
    const targets = await screen.findByRole("group", { name: "Share with" });

    expect(within(targets).getAllByRole("checkbox").map((box) => box.closest("label")!.textContent)).toEqual([
      "2호점",
      "3호점",
    ]);
  });

  it("이미 공유한 대상을 표시하고 바꾼 것만 보내요", async () => {
    shared.list.mockResolvedValue([makeSharedTemplate()]);
    await renderDialog();
    const targets = await screen.findByRole("group", { name: "Share with" });

    const unknown = within(targets).getByRole("checkbox", { name: /A workspace you're not in/ });
    expect(unknown).toBeChecked();
    expect(within(targets).getByRole("checkbox", { name: "2호점" })).toBeChecked();
    fireEvent.click(unknown);
    fireEvent.click(within(targets).getByRole("checkbox", { name: "3호점" }));
    // 껐다가 다시 켠 대상은 바꾼 것이 아니다.
    fireEvent.click(within(targets).getByRole("checkbox", { name: "2호점" }));
    fireEvent.click(within(targets).getByRole("checkbox", { name: "2호점" }));
    fireEvent.click(confirmBox());
    await publish();

    expect(shared.publish).toHaveBeenCalledWith(
      BOOK_ID,
      expect.objectContaining({
        addWorkspaceIds: ["ws-new"],
        removeWorkspaceIds: ["ws-unknown-1"],
      }),
    );
  });

  it("목록을 읽은 뒤에 다른 관리자가 게시를 거뒀으면 처음 게시하는 것으로 시작해요", async () => {
    shared.list.mockResolvedValue([makeSharedTemplate()]);
    shared.get.mockRejectedValue(apiError(404, { error: { code: "RESOURCE_NOT_FOUND" } }));
    await renderDialog();
    await screen.findByLabelText("Template name");

    expect(nameField()).toHaveValue("CS 표준");
    fireEvent.click(confirmBox());
    await publish();
    expect(shared.publish).toHaveBeenCalledWith(BOOK_ID, expect.objectContaining({ expectedPublishVersion: null }));
  });

  it("게시본을 읽지 못한 까닭이 404 가 아니면 게시하지 못하게 막아요", async () => {
    shared.list.mockResolvedValue([makeSharedTemplate()]);
    shared.get.mockRejectedValue(apiError(500, { error: { code: "INTERNAL_ERROR" } }));
    await renderDialog();

    expect(await screen.findByRole("alert")).toHaveTextContent("A server error occurred");
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
  });

  it("게시하는 동안에는 닫거나 고치거나 다시 보낼 수 없어요", async () => {
    shared.publish.mockImplementation(neverAnswers);
    const { onOpenChange } = await renderDialog();
    await screen.findByLabelText("Template name");
    fireEvent.click(confirmBox());
    await publish();

    expect(screen.getByRole("button", { name: "Publishing" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(nameField()).toBeDisabled();
    expect(screen.getByLabelText("Template description")).toBeDisabled();
    expect(confirmBox()).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.submit(nameField().closest("form")!);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(shared.publish).toHaveBeenCalledTimes(1);
  });

  it("버전이 어긋나면 확인할 자리를 다시 불러오고 확인 표시를 풀고 적은 값은 남겨요", async () => {
    shared.publish.mockRejectedValueOnce(
      apiError(409, { error: { code: CONFLICT, details: { approvedVersion: 5, publishVersion: 1 } } }),
    );
    const { onOpenChange } = await renderDialog();
    await screen.findByLabelText("Template name");
    fireEvent.change(nameField(), { target: { value: "내가 적은 이름" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "3호점" }));
    fireEvent.click(confirmBox());

    // 그 사이에 다른 관리자가 먼저 게시했고 새 버전도 승인됐다.
    shared.publishReview.mockResolvedValue(
      makeReview({
        approvedVersion: 5,
        items: [{ kind: "guide", element: { type: "guide", id: "new" }, path: "body", value: "새 문구" }],
      }),
    );
    shared.list.mockResolvedValue([makeSharedTemplate({ publishVersion: 1 })]);
    shared.get.mockResolvedValue(makeSharedTemplateDetail({ publishVersion: 1, shares: [] }));
    await publish();

    expect(await screen.findByText("새 문구")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("someone else published first");
    expect(confirmBox()).not.toBeChecked();
    expect(publishButton()).toBeDisabled();
    expect(nameField()).toHaveValue("내가 적은 이름");
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.click(confirmBox());
    await publish();
    expect(shared.publish).toHaveBeenLastCalledWith(
      BOOK_ID,
      expect.objectContaining({
        approvedVersion: 5,
        expectedPublishVersion: 1,
        name: "내가 적은 이름",
        addWorkspaceIds: ["ws-new"],
      }),
    );
  });

  it("버전이 어긋난 까닭이 게시를 거둔 것이면 처음 게시하는 것으로 이어 가요", async () => {
    shared.list.mockResolvedValue([makeSharedTemplate()]);
    shared.publish.mockRejectedValueOnce(
      apiError(409, { error: { code: CONFLICT, details: { approvedVersion: 2, publishVersion: null } } }),
    );
    await renderDialog();
    await screen.findByLabelText("Template name");
    expect(screen.getByRole("checkbox", { name: "2호점" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "3호점" }));
    fireEvent.click(confirmBox());

    // 그 사이에 다른 관리자가 게시를 거뒀다. 공유 대상도 함께 없어졌다.
    shared.list.mockResolvedValue([]);
    await publish();

    await waitFor(() => expect(screen.getByRole("checkbox", { name: "2호점" })).not.toBeChecked());
    expect(screen.getByRole("checkbox", { name: "3호점" })).toBeChecked();
    expect(confirmBox()).not.toBeChecked();

    fireEvent.click(confirmBox());
    await publish();
    expect(shared.publish).toHaveBeenLastCalledWith(
      BOOK_ID,
      expect.objectContaining({
        expectedPublishVersion: null,
        addWorkspaceIds: ["ws-new"],
        removeWorkspaceIds: [],
      }),
    );
  });

  it.each(["", "   "])("이름이 %j 이면 버튼이나 Enter 로 게시하지 못해요", async (name) => {
    await renderDialog();
    await screen.findByLabelText("Template name");
    fireEvent.click(confirmBox());
    expect(publishButton()).toBeEnabled();

    fireEvent.change(nameField(), { target: { value: name } });
    expect(publishButton()).toBeDisabled();
    fireEvent.submit(nameField().closest("form")!);
    expect(shared.publish).not.toHaveBeenCalled();
  });

  it("승인 버전은 같고 게시 버전만 어긋나도 확인 표시를 풀어요", async () => {
    shared.list.mockResolvedValue([makeSharedTemplate()]);
    shared.publish.mockRejectedValueOnce(
      apiError(409, { error: { code: CONFLICT, details: { approvedVersion: 2, publishVersion: 4 } } }),
    );
    await renderDialog();
    await screen.findByLabelText("Template name");
    fireEvent.click(confirmBox());
    shared.get.mockResolvedValue(makeSharedTemplateDetail({ publishVersion: 4 }));
    await publish();

    await waitFor(() => expect(shared.publishReview).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(confirmBox()).toBeEnabled());
    expect(confirmBox()).not.toBeChecked();
  });

  it("다시 불러오지 못하면 게시하지 못하게 막아요", async () => {
    shared.publish.mockRejectedValueOnce(apiError(409, { error: { code: CONFLICT } }));
    await renderDialog();
    await screen.findByLabelText("Template name");
    fireEvent.click(confirmBox());
    shared.publishReview.mockRejectedValue(apiError(500, { error: { code: "INTERNAL_ERROR" } }));
    await publish();

    expect(await screen.findByText("Failed to load the content to publish")).toBeInTheDocument();
    expect(confirmBox()).toBeDisabled();
    expect(publishButton()).toBeDisabled();

    shared.publishReview.mockResolvedValue(makeReview());
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(confirmBox()).toBeEnabled());
  });

  it.each([
    [
      422,
      { code: "PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_NOT_ALLOWED", details: { workspaceIds: ["ws-new"] } },
      /can't be shared with: 3호점/,
    ],
    [
      422,
      { code: "PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_LIMIT_EXCEEDED", details: { limit: 50 } },
      /up to 50 workspaces/,
    ],
    [422, { code: "PROCEDURE_BOOK_SHARED_TEMPLATE_REVIEW_REQUIRED" }, /mark it as reviewed/],
    [409, { code: "PROCEDURE_BOOK_SHARED_TEMPLATE_SOURCE_NOT_APPROVED" }, /no approved version/],
    [404, { code: "RESOURCE_NOT_FOUND" }, /procedure book doesn't exist/],
    [403, { code: "ADMIN_REQUIRED", message: "Admin role required" }, /admin/i],
  ])("게시가 %i 로 거절되면 까닭을 알리고 창을 닫지 않아요 (%j)", async (status, error, text) => {
    shared.publish.mockRejectedValue(apiError(status, { error }));
    const { onOpenChange } = await renderDialog();
    await screen.findByLabelText("Template name");
    fireEvent.click(confirmBox());
    await publish();

    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("승인 버전이 없어 확인할 자리를 읽지 못하면 까닭을 알려요", async () => {
    shared.publishReview.mockRejectedValue(
      apiError(409, { error: { code: "PROCEDURE_BOOK_SHARED_TEMPLATE_SOURCE_NOT_APPROVED" } }),
    );
    await renderDialog();

    expect(await screen.findByRole("alert")).toHaveTextContent("Approve the procedure book first");
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
  });

  it("공유 대상이 50곳을 넘으면 게시하지 못하게 막아요", async () => {
    shared.list.mockResolvedValue([makeSharedTemplate()]);
    shared.get.mockResolvedValue(
      makeSharedTemplateDetail({
        shares: Array.from({ length: 50 }, (_, index) => ({ workspaceId: `ws-${index}x`, workspaceName: null })),
      }),
    );
    await renderDialog();
    await screen.findByLabelText("Template name");
    fireEvent.click(confirmBox());
    expect(publishButton()).toBeEnabled();

    fireEvent.click(screen.getByRole("checkbox", { name: "3호점" }));
    expect(screen.getByText("You can share with up to 50 workspaces")).toBeInTheDocument();
    expect(publishButton()).toBeDisabled();
  });
});
