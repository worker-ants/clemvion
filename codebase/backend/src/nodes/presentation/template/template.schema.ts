import { z } from 'zod';
import {
  NodeComponentMetadata,
  NodePorts,
} from '../../core/node-component.interface';
import { validateButtons } from '../_shared/button.types';

// Mirror: ButtonDef in _shared/button.types.ts — keep fields in sync.
const buttonDefSchema = z
  .object({
    id: z.string().optional(),
    label: z
      .string()
      .default('')
      .meta({ ui: { label: 'Label', widget: 'expression' } }),
    type: z
      .enum(['link', 'port'])
      .default('port')
      .meta({ ui: { label: 'Type', widget: 'select' } }),
    url: z
      .string()
      .optional()
      .meta({
        ui: {
          label: 'URL',
          widget: 'expression',
          visibleWhen: { field: 'type', equals: 'link' },
        },
      }),
    style: z
      .enum(['primary', 'secondary', 'outline', 'danger'])
      .default('secondary')
      .meta({ ui: { label: 'Style', widget: 'select' } }),
    userMessage: z
      .string()
      .max(500)
      .optional()
      .meta({
        ui: {
          label: 'User Message',
          widget: 'expression',
          placeholder: '클릭 시 chat 발화 텍스트 (생략 시 자동 합성: label)',
          visibleWhen: { field: 'type', equals: 'port' },
        },
        description:
          'AI Agent render_* tool 모드에서 type="port" 버튼 클릭 시 chat 에 발화될 user message. 미설정 시 frontend 가 자동 합성 (label). type="link" 에서는 무시.',
      }),
  })
  .passthrough();

/**
 * Template renders a resolved string into `output.rendered`. With buttons,
 * the engine decorates `output.interaction.{type, data, receivedAt}` on
 * click. Shape is fully static — no enricher needed.
 */
export const templateNodeOutputSchema = z
  .object({
    config: z
      .object({
        template: z.string().optional(),
        outputFormat: z.enum(['html', 'markdown', 'text']).optional(),
        buttons: z.array(buttonDefSchema).optional(),
        buttonConfig: z.record(z.string(), z.unknown()).optional(),
      })
      .partial()
      .passthrough()
      .optional(),
    output: z
      .object({
        rendered: z.string().optional(),
        interaction: z
          .object({
            type: z.string().optional(),
            data: z.record(z.string(), z.unknown()).optional(),
            receivedAt: z.string().optional(),
          })
          .partial()
          .passthrough()
          .optional(),
      })
      .partial()
      .passthrough()
      .optional(),
    meta: z
      .object({
        interactionType: z.string().optional(),
        durationMs: z.number().optional(),
      })
      .partial()
      .passthrough()
      .optional(),
    port: z.string().optional(),
    status: z.string().optional(),
  })
  .passthrough();

/**
 * Upper bound on the stored `template` source, in characters
 * (REQ-TEMPLATE-020). Applies before expression evaluation, so a short
 * template that expands to a long result is not affected.
 */
export const TEMPLATE_MAX_LENGTH = 50_000;

/** Shown by the canvas warning and returned by `render_template`. */
export const TEMPLATE_TOO_LONG_MESSAGE = `Template body must be ${TEMPLATE_MAX_LENGTH.toLocaleString('en-US')} characters or fewer.`;

/** `outputFormat` used when the stored config has none. */
export const TEMPLATE_DEFAULT_OUTPUT_FORMAT = 'html';

export const templateNodeConfigSchema = z
  .object({
    template: z
      .string()
      .max(TEMPLATE_MAX_LENGTH)
      .default('')
      .meta({
        ui: {
          label: 'Template',
          widget: 'code',
          language: 'handlebars',
        },
      }),
    outputFormat: z
      .enum(['html', 'markdown', 'text'])
      .default(TEMPLATE_DEFAULT_OUTPUT_FORMAT)
      .meta({ ui: { label: 'Output Format', widget: 'select' } }),
    helpers: z
      .boolean()
      .default(true)
      .meta({ ui: { label: 'Enable Built-in Helpers', widget: 'checkbox' } }),
    buttons: z
      .array(buttonDefSchema)
      .default([])
      .meta({
        ui: {
          label: 'Buttons',
          widget: 'field-array',
          itemLabel: 'Button',
        },
      }),
  })
  .passthrough();
export type TemplateConfig = z.infer<typeof templateNodeConfigSchema>;

export const templateNodePorts: NodePorts = {
  inputs: [{ id: 'in', label: 'Input', type: 'data' }],
  outputs: [{ id: 'out', label: 'Output', type: 'data' }],
};

/**
 * Imperative escape hatch — global `buttons` validation only (delegated to
 * the shared `validateButtons`). Single-field "is template set?" check lives
 * in `warningRules` above so it fires the canvas badge.
 */
export function validateTemplateConfig(config: unknown): string[] {
  const c = (config ?? {}) as Record<string, unknown>;
  return validateButtons(c);
}

export const templateNodeMetadata: NodeComponentMetadata = {
  type: 'template',
  category: 'presentation',
  label: 'Template',
  description: 'Render templates',
  icon: 'FileText',
  color: '#EC4899',
  executionMetadata: { kind: 'standard' },
  isDynamicPorts: true,
  dynamicPorts: {
    kind: 'presentation-buttons',
    continueId: 'continue',
  },
  // SSOT for warnings (frontend canvas + backend handler.validate).
  // Mirror points:
  //  - frontend `templateSummary` warning (template missing)
  //  - backend handler.validate's structural string check is already covered
  //    by zod (.default('')), so the domain rules surfaced here are the
  //    "template is empty" and "template is too long" warnings.
  warningRules: [
    {
      id: 'template:no-template',
      when: '!template',
      message: 'Template body must be entered.',
    },
    {
      id: 'template:too-long',
      when: `length(template) > ${TEMPLATE_MAX_LENGTH}`,
      // 번역 대조 시험(backend-labels.test.ts)이 따옴표 문자열만 읽어서 리터럴로 적는다.
      message: 'Template body must be 50,000 characters or fewer.',
    },
  ],
  summaryTemplate: {
    template: '{{outputFormat}} · {{buttons.length}} buttons',
  },
  validateConfig: validateTemplateConfig,
};
