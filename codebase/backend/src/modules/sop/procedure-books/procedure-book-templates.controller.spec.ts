import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../../../common/guards/roles.guard';
import { ProcedureBookTemplatesController } from './procedure-book-templates.controller';

// 근거: NERV `CLE-SOP-BOOK-UI` 「API」 — 템플릿 목록은 멤버가 읽는다.
describe('ProcedureBookTemplatesController', () => {
  const controller = new ProcedureBookTemplatesController();

  it('returns the template list as a fixed list in items', () => {
    expect(controller.findAll()).toEqual({
      items: [
        {
          key: 'cafe24-cs-standard',
          name: 'Cafe24 쇼핑몰 CS 표준 절차집',
          services: ['cafe24'],
        },
      ],
    });
  });

  it('lets any workspace member read it (viewer)', () => {
    const roles = new Reflector().get<string[]>(
      ROLES_KEY,
      ProcedureBookTemplatesController.prototype.findAll,
    );
    expect(roles).toEqual(['viewer']);
  });
});
