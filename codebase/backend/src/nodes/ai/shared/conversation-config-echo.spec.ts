import { aiAgentNodeConfigSchema } from '../ai-agent/ai-agent.schema';
import { informationExtractorNodeConfigSchema } from '../information-extractor/information-extractor.schema';
import { sopAgentNodeConfigSchema } from '../sop-agent/sop-agent.schema';
import { conversationConfigEchoOf } from './conversation-config-echo';

describe('conversationConfigEchoOf', () => {
  it.each([
    ['ai_agent', Object.keys(aiAgentNodeConfigSchema.shape)],
    [
      'information_extractor',
      Object.keys(informationExtractorNodeConfigSchema.shape).map((key) =>
        key === 'outputSchema' ? 'schema' : key,
      ),
    ],
    ['sop_agent', Object.keys(sopAgentNodeConfigSchema.shape)],
  ])('%s 는 스키마에 있는 필드만 싣는다', (nodeType, fields) => {
    const echo = conversationConfigEchoOf(
      nodeType,
      { maxTurns: 5, apiKey: 'sk-secret' },
      'gpt-4o',
    );

    expect(Object.keys(echo).sort()).toEqual([...fields].sort());
    expect(echo.maxTurns).toBe(5);
  });

  it.each(['ai_agent', 'information_extractor'])(
    '%s 는 모델을 고르지 않았으면 대화 상태의 모델을 싣는다',
    (nodeType) => {
      const modelOf = (raw: Record<string, unknown>) =>
        conversationConfigEchoOf(nodeType, raw, 'gpt-4o').model;

      expect(modelOf({})).toBe('gpt-4o');
      expect(modelOf({ model: '{{ vars.model }}' })).toBe('{{ vars.model }}');
    },
  );

  it('대화를 이어 가지 않는 노드는 비워 둔다', () => {
    expect(conversationConfigEchoOf('http_request', { url: 'x' }, 'm')).toEqual(
      {},
    );
  });
});
