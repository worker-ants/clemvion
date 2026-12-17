import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { UsageWorkflow } from "@/lib/api/integrations";
import type { TFunction } from "@/lib/i18n";

// URL slug 이 SoT — useWorkspaceSlug 이 params.slug 를 우선 반환한다.
vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "team-x" }),
}));

import { UsageNodeList } from "../usage-node-list";

const t = ((k: string) => k) as unknown as TFunction;
const usages: UsageWorkflow[] = [
  {
    workflowId: "wf-1",
    workflowName: "My Workflow",
    isActive: true,
    authorIsIntegrationOwner: true,
    nodes: [{ id: "n1", label: "Node A", type: "http_request", usageKind: "direct" }],
  },
];

describe("UsageNodeList — editor link is slug-prefixed (phase 2)", () => {
  it("tab variant: workflow name links to /w/<slug>/workflows/<id>", () => {
    render(<UsageNodeList usages={usages} t={t} variant="tab" />);
    const link = screen.getByText("My Workflow").closest("a");
    expect(link).toHaveAttribute("href", "/w/team-x/workflows/wf-1");
  });

  it("dialog variant: 'open workflow' action links to /w/<slug>/workflows/<id>", () => {
    render(<UsageNodeList usages={usages} t={t} variant="dialog" />);
    const hrefs = screen
      .getAllByRole("link")
      .map((l) => l.getAttribute("href"));
    expect(hrefs).toContain("/w/team-x/workflows/wf-1");
  });
});

describe("UsageNodeList — usageKind badge (REQ-INTMGMT-018)", () => {
  const byKind: UsageWorkflow[] = [
    {
      workflowId: "wf-2",
      workflowName: "Badges",
      isActive: true,
      authorIsIntegrationOwner: true,
      nodes: [
        { id: "d", label: "Direct node", type: "http_request", usageKind: "direct" },
        { id: "m", label: "MCP node", type: "ai_agent", usageKind: "mcp" },
        { id: "c", label: "SOP node", type: "sop_agent", usageKind: "connection" },
      ],
    },
  ];

  function rowOf(label: string): HTMLElement {
    const row = screen.getByText(label, { exact: false }).closest("li");
    if (!row) throw new Error(`no row for ${label}`);
    return row;
  }

  it("marks MCP references with the MCP badge and SOP agent connections with the SOP badge", () => {
    render(<UsageNodeList usages={byKind} t={t} variant="tab" />);
    expect(rowOf("MCP node")).toHaveTextContent("integrations.usageMcpBadge");
    expect(rowOf("MCP node")).not.toHaveTextContent("integrations.usageSopBadge");
    expect(rowOf("SOP node")).toHaveTextContent("integrations.usageSopBadge");
    expect(rowOf("SOP node")).not.toHaveTextContent("integrations.usageMcpBadge");
  });

  it("shows no badge for direct references", () => {
    render(<UsageNodeList usages={byKind} t={t} variant="dialog" />);
    expect(rowOf("Direct node")).not.toHaveTextContent("integrations.usageMcpBadge");
    expect(rowOf("Direct node")).not.toHaveTextContent("integrations.usageSopBadge");
  });
});
