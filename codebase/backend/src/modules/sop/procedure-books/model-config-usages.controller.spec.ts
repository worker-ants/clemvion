import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../../../common/guards/roles.guard';
import { ModelConfigUsagesController } from './model-config-usages.controller';
import type { ModelConfigUsagesService } from './model-config-usages.service';

// 근거: NERV `CLE-AI-MODELS` 「API」 · 「권한」 — 사용처 조회는 뷰어 이상이 한다.
describe('ModelConfigUsagesController', () => {
  it('delegates to the service with the config id and workspace id', async () => {
    const list = {
      items: [
        {
          procedureBookId: 'book-1',
          procedureBookName: '환불 절차',
          version: 2,
        },
      ],
    };
    const findUsages = jest.fn().mockResolvedValue(list);
    const controller = new ModelConfigUsagesController({
      findUsages,
    } as unknown as ModelConfigUsagesService);

    await expect(controller.findUsages('cfg-1', 'ws-1')).resolves.toBe(list);
    expect(findUsages).toHaveBeenCalledWith('cfg-1', 'ws-1');
  });

  // 멤버십은 `RolesGuard` 가 `@WorkspaceId()` 를 보고 늘 확인한다. 역할 요구가 없어야 뷰어가 조회할 수 있다.
  it('requires no role above membership', () => {
    const reflector = new Reflector();
    expect(
      reflector.getAllAndOverride<string[] | undefined>(ROLES_KEY, [
        ModelConfigUsagesController.prototype.findUsages,
        ModelConfigUsagesController,
      ]),
    ).toBeUndefined();
  });
});
