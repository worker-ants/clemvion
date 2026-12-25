import { BadRequestException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { AlertsService } from './alerts.service';
import type { AlertRule } from './entities/alert-rule.entity';
import type { Workflow } from '../workflows/entities/workflow.entity';
import type { ProcedureBook } from '../sop/procedure-books/entities/procedure-book.entity';
import type { CreateAlertRuleDto } from './dto/alert-rule.dto';

// spec 1-data-model §1.1 — 규칙이 가리키는 워크플로는 같은 워크스페이스의 것만. 평가 SQL 이 워크스페이스로 걸러 끊긴 참조로
// 남던 자리다(`review/code/2026/09/27/21_43_01` W1 — 같은 헬퍼를 붙인 자리 중 여기만 단위 테스트가 없었다).
describe('AlertsService.create — workflowId 소속', () => {
  const repo = {
    create: jest.fn((row: unknown) => row),
    save: jest.fn((row: unknown) => Promise.resolve(row)),
  };
  const workflowRepo = { exists: jest.fn() };
  const service = new AlertsService(
    repo as unknown as Repository<AlertRule>,
    workflowRepo as unknown as Repository<Workflow>,
    { exists: jest.fn() } as unknown as Repository<ProcedureBook>,
  );
  const base = { type: 'failure_rate', threshold: 10 } as CreateAlertRuleDto;

  beforeEach(() => jest.clearAllMocks());

  it('workflowId 가 이 워크스페이스의 워크플로가 아니면 400 이고 저장하지 않는다', async () => {
    workflowRepo.exists.mockResolvedValue(false);
    const err = await service
      .create('ws-1', 'u-1', { ...base, workflowId: 'other-ws-wf' })
      .catch((err_: unknown) => err_);
    expect(workflowRepo.exists).toHaveBeenCalledWith({
      where: { id: 'other-ws-wf', workspaceId: 'ws-1' },
    });
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'workflowId', code: 'INVALID_FIELD' }],
    });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('같은 워크스페이스의 워크플로면 저장한다', async () => {
    workflowRepo.exists.mockResolvedValue(true);
    await service.create('ws-1', 'u-1', { ...base, workflowId: 'wf-1' });
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ workflowId: 'wf-1', workspaceId: 'ws-1' }),
    );
  });

  it('workflowId 가 없으면(워크스페이스 전역 규칙) 조회하지 않는다', async () => {
    await service.create('ws-1', 'u-1', base);
    expect(workflowRepo.exists).not.toHaveBeenCalled();
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ workflowId: null }),
    );
  });
});

// 근거: NERV `CLE-OBS-NOTIFY-RULES` 「API」(대상과 유형 · SOP 유형의 평가 기간), REQ-NOTIFY-058 ~ 060.
describe('AlertsService — SOP 유형의 대상과 평가 기간', () => {
  const repo = {
    create: jest.fn((row: unknown) => row),
    save: jest.fn((row: unknown) => Promise.resolve(row)),
    findOne: jest.fn(),
  };
  const workflowRepo = { exists: jest.fn() };
  const bookRepo = { exists: jest.fn() };
  const service = new AlertsService(
    repo as unknown as Repository<AlertRule>,
    workflowRepo as unknown as Repository<Workflow>,
    bookRepo as unknown as Repository<ProcedureBook>,
  );
  const SOP_TYPES = ['sop_violation', 'sop_tool_failure_rate'] as const;
  const EXECUTION_TYPES = ['failure_rate', 'duration', 'llm_cost'] as const;
  const dto = (partial: Record<string, unknown>) =>
    ({ threshold: 0, ...partial }) as unknown as CreateAlertRuleDto;

  /** 던진 400 의 본문. 던지지 않으면 시험이 실패한다. */
  async function rejected(run: Promise<unknown>): Promise<unknown> {
    const err = await run.then(
      () => null,
      (err_: unknown) => err_,
    );
    expect(err).toBeInstanceOf(BadRequestException);
    return (err as BadRequestException).getResponse();
  }

  beforeEach(() => {
    jest.clearAllMocks();
    workflowRepo.exists.mockResolvedValue(true);
    bookRepo.exists.mockResolvedValue(true);
  });

  it.each(SOP_TYPES)(
    '%s 는 같은 워크스페이스의 절차집으로 좁혀 저장한다',
    async (type) => {
      await service.create(
        'ws-1',
        'u-1',
        dto({ type, procedureBookId: 'book-1' }),
      );
      expect(bookRepo.exists).toHaveBeenCalledWith({
        where: { id: 'book-1', workspaceId: 'ws-1' },
      });
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          type,
          procedureBookId: 'book-1',
          workflowId: null,
        }),
      );
    },
  );

  it('절차집을 비우면 조회하지 않고 워크스페이스 전체 규칙으로 저장한다', async () => {
    await service.create('ws-1', 'u-1', dto({ type: 'sop_violation' }));
    expect(bookRepo.exists).not.toHaveBeenCalled();
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ procedureBookId: null, workflowId: null }),
    );
  });

  it('절차집이 이 워크스페이스에 없으면 400 이고 저장하지 않는다', async () => {
    bookRepo.exists.mockResolvedValue(false);
    const body = await rejected(
      service.create(
        'ws-1',
        'u-1',
        dto({ type: 'sop_violation', procedureBookId: 'other-ws-book' }),
      ),
    );
    expect(body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'procedureBookId', code: 'INVALID_FIELD' }],
    });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it.each(SOP_TYPES)('%s 에 workflowId 를 주면 400 이다', async (type) => {
    const body = await rejected(
      service.create('ws-1', 'u-1', dto({ type, workflowId: 'wf-1' })),
    );
    expect(body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'workflowId', code: 'INVALID_FIELD' }],
    });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it.each(EXECUTION_TYPES)(
    '%s 에 procedureBookId 를 주면 400 이다',
    async (type) => {
      const body = await rejected(
        service.create('ws-1', 'u-1', dto({ type, procedureBookId: 'book-1' })),
      );
      expect(body).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ field: 'procedureBookId', code: 'INVALID_FIELD' }],
      });
      expect(repo.save).not.toHaveBeenCalled();
    },
  );

  it.each(['P7DT1S', 'P8D', 'PT169H'])(
    'SOP 유형의 평가 기간 %s 는 7일을 넘어 400 이다',
    async (window) => {
      const body = await rejected(
        service.create('ws-1', 'u-1', dto({ type: 'sop_violation', window })),
      );
      expect(body).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ field: 'window', code: 'INVALID_FIELD' }],
      });
      expect(repo.save).not.toHaveBeenCalled();
    },
  );

  // 해석할 수 없는 문자열은 다른 유형과 같이 저장되고 평가할 때 1시간으로 읽는다
  it.each(['P7D', 'PT168H', 'PT1H', 'nonsense'])(
    'SOP 유형의 평가 기간 %s 는 저장한다',
    async (window) => {
      await service.create(
        'ws-1',
        'u-1',
        dto({ type: 'sop_violation', window }),
      );
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ window }),
      );
    },
  );

  it.each(EXECUTION_TYPES)(
    '%s 의 평가 기간에는 7일 상한이 없다',
    async (type) => {
      await service.create('ws-1', 'u-1', dto({ type, window: 'P30D' }));
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ window: 'P30D' }),
      );
    },
  );

  it('어긋난 필드가 여럿이면 모두 알린다', async () => {
    const body = await rejected(
      service.create(
        'ws-1',
        'u-1',
        dto({ type: 'sop_violation', workflowId: 'wf-1', window: 'P8D' }),
      ),
    );
    expect(
      (body as { details: { field: string }[] }).details.map((d) => d.field),
    ).toEqual(['workflowId', 'window']);
  });

  it('SOP 규칙을 고칠 때도 7일보다 긴 평가 기간은 400 이고 저장하지 않는다', async () => {
    repo.findOne.mockResolvedValue({ type: 'sop_violation', window: 'PT1H' });
    const body = await rejected(
      service.update('rule-1', 'ws-1', { window: 'P8D' }),
    );
    expect(body).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ field: 'window', code: 'INVALID_FIELD' }],
    });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('기존 유형의 규칙은 7일보다 긴 평가 기간으로 고칠 수 있다', async () => {
    repo.findOne.mockResolvedValue({ type: 'duration', window: 'PT1H' });
    await service.update('rule-1', 'ws-1', { window: 'P8D' });
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ window: 'P8D' }),
    );
  });
});
