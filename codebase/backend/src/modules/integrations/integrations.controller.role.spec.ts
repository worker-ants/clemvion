import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { IntegrationOAuthService } from './integration-oauth.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { RolesGuard } from '../../common/guards/roles.guard';

/**
 * 통합 컨트롤러가 요청자 역할을 **가드가 읽은 값으로** 받는지 HTTP 로 본다(CLE-T-22Y9NQ).
 *
 * 종전에는 `RolesGuard` 가 `getMemberRole` 로 역할을 읽고, 핸들러가 `roleOf` → `IntegrationsService.resolveRole` 로 같은
 * 행을 또 읽었다. 이제 핸들러는 `@CurrentWorkspaceRole()` 로 가드의 기록을 받는다. 데코레이터의 파이프는 Nest 가 DI 로
 * 만들고 `await` 해서 넘기므로, 그 두 가지가 실제 Nest 파이프라인에서 되는지는 단위 테스트가 아니라 여기서 본다.
 *
 * 진짜는 컨트롤러 · `RolesGuard` · 데코레이터 파이프다. 서비스와 `WorkspacesService` 는 mock 이다.
 */
describe('IntegrationsController — 요청자 역할은 가드가 읽은 값이다 (HTTP)', () => {
  let app: INestApplication;
  let getMemberRole: jest.Mock;
  let service: {
    remove: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    rotate: jest.Mock;
    requireModifiable: jest.Mock;
    assertCanCreate: jest.Mock;
    listMcpTools: jest.Mock;
  };
  let oauth: { begin: jest.Mock };

  const TOKEN_WS = '66666666-7777-4888-8999-aaaaaaaaaaaa';
  const HEADER_WS = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
  const INTEGRATION_ID = '11111111-2222-4333-8444-555555555555';
  const USER = 'user-1';

  beforeAll(async () => {
    getMemberRole = jest.fn();
    service = {
      remove: jest.fn().mockResolvedValue(undefined),
      create: jest.fn().mockResolvedValue({ id: INTEGRATION_ID }),
      update: jest.fn().mockResolvedValue({ id: INTEGRATION_ID }),
      rotate: jest.fn().mockResolvedValue({ id: INTEGRATION_ID }),
      requireModifiable: jest.fn().mockResolvedValue(undefined),
      assertCanCreate: jest.fn(),
      listMcpTools: jest
        .fn()
        .mockResolvedValue({ items: [], truncated: false }),
    };
    oauth = { begin: jest.fn().mockResolvedValue({ state: 's' }) };
    const moduleRef = await Test.createTestingModule({
      controllers: [IntegrationsController],
      providers: [
        { provide: IntegrationsService, useValue: service },
        { provide: IntegrationOAuthService, useValue: oauth },
        { provide: WorkspacesService, useValue: { getMemberRole } },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    // 인증 가드가 없으므로 `request.user` 를 여기서 채운다. 토큰의 활성 워크스페이스는 TOKEN_WS 다.
    app.use((req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { sub: USER, workspaceId: TOKEN_WS };
      next();
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    getMemberRole.mockReset();
    for (const fn of [...Object.values(service), oauth.begin]) fn.mockClear();
  });

  it('DELETE /:id — 역할을 한 번만 읽고 그 값을 서비스에 넘긴다', async () => {
    getMemberRole.mockResolvedValue('admin');

    const res = await request(app.getHttpServer()).delete(
      `/integrations/${INTEGRATION_ID}`,
    );

    expect(res.status).toBe(204);
    expect(getMemberRole).toHaveBeenCalledTimes(1);
    expect(getMemberRole).toHaveBeenCalledWith(TOKEN_WS, USER);
    expect(service.remove).toHaveBeenCalledWith(
      INTEGRATION_ID,
      TOKEN_WS,
      USER,
      'admin',
    );
  });

  it('헤더로 워크스페이스를 바꾸면 그 워크스페이스의 역할을 한 번 읽어 넘긴다', async () => {
    getMemberRole.mockImplementation((ws: string) =>
      Promise.resolve(ws === HEADER_WS ? 'editor' : 'owner'),
    );

    const res = await request(app.getHttpServer())
      .patch(`/integrations/${INTEGRATION_ID}`)
      .set('X-Workspace-Id', HEADER_WS)
      .send({ name: 'Renamed' });

    expect(res.status).toBe(200);
    expect(getMemberRole).toHaveBeenCalledTimes(1);
    expect(getMemberRole).toHaveBeenCalledWith(HEADER_WS, USER);
    expect(service.update).toHaveBeenCalledWith(
      INTEGRATION_ID,
      HEADER_WS,
      USER,
      'editor',
      { name: 'Renamed' },
    );
  });

  it('가드가 역할 미달로 막으면 핸들러는 돌지 않는다', async () => {
    getMemberRole.mockResolvedValue('viewer');

    const res = await request(app.getHttpServer())
      .post('/integrations')
      .send({ name: 'x' });

    expect(res.status).toBe(403);
    expect(service.create).not.toHaveBeenCalled();
    expect(getMemberRole).toHaveBeenCalledTimes(1);
  });

  it('GET /:id/mcp-tools 는 편집자 이상만 부른다', async () => {
    const get = () =>
      request(app.getHttpServer()).get(
        `/integrations/${INTEGRATION_ID}/mcp-tools`,
      );
    getMemberRole.mockResolvedValue('viewer');
    expect((await get()).status).toBe(403);
    expect(service.listMcpTools).not.toHaveBeenCalled();

    getMemberRole.mockResolvedValue('editor');
    expect((await get()).status).toBe(200);
    expect(service.listMcpTools).toHaveBeenCalledWith(
      INTEGRATION_ID,
      TOKEN_WS,
      USER,
    );
  });

  it('POST /:id/rotate — 역할을 한 번 읽어 넘긴다(잠금 안 재조회는 서비스 몫이다)', async () => {
    getMemberRole.mockResolvedValue('admin');

    const res = await request(app.getHttpServer())
      .post(`/integrations/${INTEGRATION_ID}/rotate`)
      .send({ credentials: { token: 't' } });

    expect(res.status).toBe(200);
    expect(getMemberRole).toHaveBeenCalledTimes(1);
    expect(service.rotate).toHaveBeenCalledWith(
      INTEGRATION_ID,
      TOKEN_WS,
      USER,
      'admin',
      { credentials: { token: 't' } },
    );
  });

  it('POST /oauth/begin (new) — 생성 판정과 begin 에 같은 역할을 넘긴다', async () => {
    getMemberRole.mockResolvedValue('editor');

    const res = await request(app.getHttpServer())
      .post('/integrations/oauth/begin')
      .send({ service: 'google', mode: 'new', scope: 'personal' });

    expect(res.status).toBe(200);
    expect(getMemberRole).toHaveBeenCalledTimes(1);
    expect(service.assertCanCreate).toHaveBeenCalledWith('personal', 'editor');
    expect(service.requireModifiable).not.toHaveBeenCalled();
    expect(oauth.begin).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'new', requesterRole: 'editor' }),
    );
  });

  it('POST /oauth/begin (reauthorize) — 대상 통합의 변경 판정에 역할을 넘긴다', async () => {
    getMemberRole.mockResolvedValue('admin');

    const res = await request(app.getHttpServer())
      .post('/integrations/oauth/begin')
      .send({
        service: 'google',
        mode: 'reauthorize',
        integrationId: INTEGRATION_ID,
      });

    expect(res.status).toBe(200);
    expect(getMemberRole).toHaveBeenCalledTimes(1);
    expect(service.requireModifiable).toHaveBeenCalledWith(
      INTEGRATION_ID,
      TOKEN_WS,
      USER,
      'admin',
      'reauthorize',
    );
    expect(service.assertCanCreate).not.toHaveBeenCalled();
  });
});
