import { z } from 'zod';
import {
  evaluateWarnings,
  renderSummaryTemplate,
} from '@workflow/node-summary';
import {
  TEMPLATE_MAX_LENGTH,
  TEMPLATE_TOO_LONG_MESSAGE,
  templateNodeConfigSchema,
  templateNodeMetadata,
  validateTemplateConfig,
} from './template.schema';
import { evaluateMetadataBlockingErrors } from '../../core/metadata-validation';

describe('templateNodeMetadata.warningRules', () => {
  const firedIds = (config: unknown) =>
    evaluateWarnings(
      config as Record<string, unknown>,
      templateNodeMetadata.warningRules,
    ).map((w) => w.id);

  describe('template:no-template', () => {
    it('fires when template is missing', () => {
      expect(firedIds({})).toContain('template:no-template');
    });

    it('fires when template is empty string', () => {
      expect(firedIds({ template: '' })).toContain('template:no-template');
    });

    it('does NOT fire when template body is set', () => {
      expect(firedIds({ template: 'Hello {{name}}' })).not.toContain(
        'template:no-template',
      );
    });
  });
});

describe('template 길이 상한 (REQ-TEMPLATE-020)', () => {
  const firedIds = (template: string) =>
    evaluateWarnings({ template }, templateNodeMetadata.warningRules).map(
      (w) => w.id,
    );

  it('상한은 50,000자다', () => {
    expect(TEMPLATE_MAX_LENGTH).toBe(50_000);
  });

  it('경고 문구가 render_template 이 돌려주는 문구와 같다', () => {
    const rule = templateNodeMetadata.warningRules?.find(
      ({ id }) => id === 'template:too-long',
    );
    expect(rule?.message).toBe(TEMPLATE_TOO_LONG_MESSAGE);
  });

  it.each([
    ['상한과 같으면 통과한다', 0, []],
    ['한 글자 넘으면 경고한다', 1, ['template:too-long']],
  ])('%s', (_label, extra, expected) => {
    const template = 'a'.repeat(TEMPLATE_MAX_LENGTH + extra);
    expect(firedIds(template)).toEqual(expected);
    expect(templateNodeConfigSchema.safeParse({ template }).success).toBe(
      expected.length === 0,
    );
  });
});

describe('validateTemplateConfig (imperative)', () => {
  it('returns [] when no buttons configured', () => {
    expect(
      validateTemplateConfig({ template: 'hi', outputFormat: 'html' }),
    ).toEqual([]);
  });

  it('forwards global buttons errors via shared validateButtons', () => {
    const errors = validateTemplateConfig({
      template: 'hi',
      buttons: [{ id: '', label: '', type: 'port' }],
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        'buttons[0].id is required',
        'buttons[0].label is required and must be a string',
      ]),
    );
  });
});

describe('evaluateMetadataBlockingErrors integration (template)', () => {
  it('emits the warning when template body is empty', () => {
    expect(evaluateMetadataBlockingErrors(templateNodeMetadata, {})).toContain(
      'Template body must be entered.',
    );
  });

  it('returns [] when template is set and no buttons configured', () => {
    expect(
      evaluateMetadataBlockingErrors(templateNodeMetadata, {
        template: 'Hello',
      }),
    ).toEqual([]);
  });
});

/**
 * buttonDefSchema.userMessage — 검증 스위트
 *
 * SoT: spec/4-nodes/6-presentation/0-common.md §1 (ButtonDef 필드 정의),
 *      §10.8 (AI Agent render_* tool 모드 user-message 합성 우선순위).
 * `userMessage` 필드는 LLM 이 명시하는 chat 발화 텍스트 override.
 * 미설정 시 frontend 가 label 기반 합성. type="link" 에서는 클릭 시 무시.
 */
describe('buttonDefSchema — userMessage (spec/4-nodes/6-presentation/0-common.md §1, §10.8)', () => {
  it('preserves userMessage on global buttons and exposes it in JSON Schema', () => {
    const result = templateNodeConfigSchema.parse({
      template: 'Hello {{ name }}',
      buttons: [
        {
          id: 'a',
          label: 'Reply',
          type: 'port',
          userMessage: 'Yes, hello',
        },
      ],
    });
    expect(result.buttons[0].userMessage).toBe('Yes, hello');

    const jsonSchema = z.toJSONSchema(templateNodeConfigSchema) as unknown as {
      properties?: {
        buttons?: {
          items?: { properties?: Record<string, { type?: string }> };
        };
      };
    };
    expect(
      jsonSchema.properties?.buttons?.items?.properties?.userMessage,
    ).toBeDefined();
  });
});

describe('templateNodeMetadata.summaryTemplate (캔버스 요약)', () => {
  it('renders {{outputFormat}} · {{buttons.length}} buttons', () => {
    expect(
      renderSummaryTemplate(templateNodeMetadata.summaryTemplate, {
        outputFormat: 'html',
        buttons: [{ id: 'a' }, { id: 'b' }],
      }),
    ).toMatchObject({ text: 'html · 2 buttons' });
  });
});
