import { SopAgentHandler } from './sop-agent.handler';
import { sopAgentNodeComponent } from './sop-agent.component';
import { AI_COMPONENTS } from '../index';
import type { ExecutionContext } from '../../core/node-handler.interface';

const BOOK_ID = '11111111-1111-4111-8111-111111111111';

describe('SopAgentHandler (등록 단계)', () => {
  const handler = new SopAgentHandler();

  it('절차집이 비면 실행 전 검증에서 막는다 (REQ-SOPNODE-009)', () => {
    const result = handler.validate({});
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('Procedure book must be selected.');
  });

  it('설정 모양이 어긋나도 실행 전 검증에서 막는다', () => {
    const result = handler.validate({
      procedureBookId: BOOK_ID,
      maxTurns: 999,
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.startsWith('maxTurns:'))).toBe(true);
  });

  it('절차집을 고르고 모양이 맞으면 검증을 통과한다', () => {
    expect(handler.validate({ procedureBookId: BOOK_ID })).toEqual({
      valid: true,
      errors: [],
    });
  });

  it('실행은 아직 지원하지 않아 분명한 에러로 끝난다', async () => {
    await expect(
      handler.execute({}, { procedureBookId: BOOK_ID }, {} as ExecutionContext),
    ).rejects.toThrow('SOP Agent');
  });
});

describe('sopAgentNodeComponent', () => {
  it('AI_COMPONENTS 에 한 줄로 등록된다 (REQ-SOPNODE-001)', () => {
    expect(AI_COMPONENTS).toContain(sopAgentNodeComponent);
    expect(
      AI_COMPONENTS.filter((c) => c.metadata.type === 'sop_agent'),
    ).toHaveLength(1);
  });

  it('createHandler 가 SopAgentHandler 를 만든다', () => {
    expect(
      sopAgentNodeComponent.createHandler(
        {} as Parameters<typeof sopAgentNodeComponent.createHandler>[0],
      ),
    ).toBeInstanceOf(SopAgentHandler);
  });
});
