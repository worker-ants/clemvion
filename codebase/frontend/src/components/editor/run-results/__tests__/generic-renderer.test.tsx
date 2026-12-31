import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import type { NodeResult } from "@/lib/stores/execution-store";
import { GenericRenderer } from "../renderers/generic-renderer";

const NOTICE = "에러가 나서 기본 출력을 대신 썼어요.";

const result = (over: Partial<NodeResult>): NodeResult => ({
  nodeId: "http-1",
  nodeLabel: "주문 조회",
  nodeType: "http_request",
  nodeCategory: "integration",
  status: "completed",
  outputData: { fallback: true },
  ...over,
});

describe("GenericRenderer", () => {
  it("기본 출력으로 끝난 노드는 안내와 원래 에러를 함께 보인다", () => {
    render(<GenericRenderer result={result({ error: "upstream timed out" })} />);
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(screen.getByText("upstream timed out")).toBeInTheDocument();
  });

  it("실패한 노드에는 기본 출력 안내를 붙이지 않는다", () => {
    render(
      <GenericRenderer
        result={result({ status: "failed", error: "upstream timed out" })}
      />,
    );
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(screen.getByText("upstream timed out")).toBeInTheDocument();
  });

  it("에러 없이 끝난 노드에는 안내가 없다", () => {
    render(<GenericRenderer result={result({})} />);
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });
});
