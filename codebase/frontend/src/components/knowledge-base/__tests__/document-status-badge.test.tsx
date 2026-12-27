import { beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type { DocumentEmbeddingStatus } from "@/lib/api/knowledge-bases";
import { DocumentStatusBadge } from "../document-status-badge";

async function tooltipText(label: string): Promise<string> {
  await userEvent.hover(screen.getByText(label));
  return (await screen.findByRole("tooltip")).textContent ?? "";
}

describe("DocumentStatusBadge", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: "ko" });
  });

  it.each([
    // 저장된 값은 실패한 시도의 수다. 마지막 실패는 재시도로 세지 않는다.
    ["error", 2, "재시도 중", "재시도 2/3"],
    ["processing", 1, "처리 중", "재시도 1/3"],
    ["failed", 4, "실패", "재시도 3/3"],
  ] satisfies [DocumentEmbeddingStatus, number, string, string][])(
    "%s 이고 실패한 시도가 %i번이면 %s 배지의 툴팁에 「%s」 를 보인다",
    async (status, retryCount, label, expected) => {
      render(<DocumentStatusBadge status={status} retryCount={retryCount} />);

      expect(await tooltipText(label)).toContain(expected);
    },
  );

  it("재시도 없이 실패하면 횟수 없이 까닭만 한국어로 보인다", async () => {
    render(
      <DocumentStatusBadge
        status="failed"
        retryCount={1}
        errorMessage="This PDF could not be read. The file may be damaged."
      />,
    );

    const text = await tooltipText("실패");
    expect(text).toContain("PDF 를 읽지 못했어요. 파일이 깨졌을 수 있어요.");
    expect(text).not.toContain("재시도");
  });

  it("영어 화면에는 서버의 문구를 그대로 보인다", async () => {
    useLocaleStore.setState({ locale: "en" });
    const message = "This PDF could not be read. The file may be damaged.";
    render(
      <DocumentStatusBadge status="failed" retryCount={1} errorMessage={message} />,
    );

    expect(await tooltipText("Failed")).toContain(message);
  });

  it.each([
    ["completed", 2, "준비됨"],
    ["pending", 2, "대기 중"],
    ["failed", 1, "실패"],
    ["processing", 0, "처리 중"],
  ] satisfies [DocumentEmbeddingStatus, number, string][])(
    "%s 이고 보일 까닭도 횟수(%i)도 없으면 툴팁을 달지 않는다",
    (status, retryCount, label) => {
      render(
        <DocumentStatusBadge
          status={status}
          retryCount={retryCount}
          errorMessage={null}
        />,
      );

      expect(screen.getByText(label).closest("[data-state]")).toBeNull();
    },
  );
});
