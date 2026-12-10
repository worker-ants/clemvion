import type { ComponentType } from "react";

// Logic
import {
  IfElseConfig,
  SwitchConfig,
  LoopConfig,
  VariableDeclarationConfig,
  VariableModificationConfig,
  FilterConfig,
  ParallelConfig,
} from "./logic-configs";

// Flow
import { WorkflowConfig } from "./flow-configs";

// AI
import { SopAgentConfig } from "./sop-agent-config";

// Integration
import {
  HttpRequestConfig,
  DatabaseQueryConfig,
  SendEmailConfig,
  Cafe24Config,
  MakeshopConfig,
} from "./integration-configs";

// Data
import { TransformConfig, CodeConfig } from "./data-configs";

// Presentation
import {
  TableConfig,
  ChartConfig,
  FormConfig,
  TemplateConfig,
} from "./presentation-configs";

// Trigger
import { ManualTriggerConfig } from "./trigger-configs";

type ConfigProps = {
  config: Record<string, unknown>;
  onChange: (config: Record<string, unknown>) => void;
};

/**
 * Node types that have custom config UIs that should NOT be replaced by the
 * schema-driven auto-form. When the underlying zod schema + widget registry
 * becomes expressive enough for a given node, remove its entry from this map
 * and the auto-form will take over.
 */
export const OVERRIDE_REGISTRY: Record<string, ComponentType<ConfigProps>> = {
  // Trigger
  manual_trigger: ManualTriggerConfig,
  // Logic
  if_else: IfElseConfig,
  switch: SwitchConfig,
  loop: LoopConfig,
  variable_declaration: VariableDeclarationConfig,
  variable_modification: VariableModificationConfig,
  // `split`, `map`, `foreach`, `merge` are migrated to auto-form (schema-driven).
  parallel: ParallelConfig,
  filter: FilterConfig,
  // Flow
  workflow: WorkflowConfig,
  // AI — ai_agent · text_classifier · information_extractor migrated to
  // auto-form (schema-driven). Their zod schemas emit full ui hints
  // (conversation-context · agent-memory · system-context · field-array
  // examples/enumValues), so the bespoke forms were redundant (cross-audit V-02).
  // sop_agent stays bespoke: its connection fields use `integration-selector`,
  // which auto-form cannot render (REQ-NODEUI-037), and picking a procedure book
  // fills connections as a cross-field side effect (CLE-NODE-SOP-CONFIG).
  sop_agent: SopAgentConfig,
  // Integration
  http_request: HttpRequestConfig,
  database_query: DatabaseQueryConfig,
  send_email: SendEmailConfig,
  cafe24: Cafe24Config,
  makeshop: MakeshopConfig,
  // Data
  transform: TransformConfig,
  code: CodeConfig,
  // Presentation — carousel migrated to auto-form (schema-driven)
  // table: kept as override — column/row sync requires cross-field side effects
  table: TableConfig,
  chart: ChartConfig,
  form: FormConfig,
  template: TemplateConfig,
};
