import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import request from 'supertest';
import { createGlobalBodyParsers } from './hooks-body-parser';
import {
  createProcedureBookBodyParser,
  isLargeProcedureBookRequest,
  PROCEDURE_BOOK_MAX_BODY_BYTES,
  PROCEDURE_BOOK_ROUTE_PREFIX,
} from './procedure-book-body-parser';

const ID = '3f1c2a4e-1b2c-4d5e-8f90-1a2b3c4d5e6f';

describe('isLargeProcedureBookRequest — 1MB 한도를 거는 요청 (REQ-SOPBOOK-035)', () => {
  it.each([
    ['POST', '/'],
    ['POST', ''],
    ['PATCH', `/${ID}`],
    ['PATCH', `/${ID}/`],
    ['POST', `/${ID}/import`],
    ['POST', `/${ID}/check`],
  ])('%s %s 는 1MB 다', (method, path) => {
    expect(isLargeProcedureBookRequest(method, path)).toBe(true);
  });

  it.each([
    ['GET', '/'],
    ['DELETE', `/${ID}`],
    ['POST', `/${ID}/approve`],
    ['POST', `/${ID}/versions/2/restore`],
    ['PATCH', '/'],
    ['POST', `/${ID}`],
    ['POST', `/${ID}/import/extra`],
  ])('%s %s 는 서버 기본 한도다', (method, path) => {
    expect(isLargeProcedureBookRequest(method, path)).toBe(false);
  });

  it('한도는 1 MiB 이고 경로는 /api/procedure-books 다', () => {
    expect(PROCEDURE_BOOK_MAX_BODY_BYTES).toBe(1024 * 1024);
    expect(PROCEDURE_BOOK_ROUTE_PREFIX).toBe('/api/procedure-books');
  });
});

describe('createProcedureBookBodyParser — main.ts 와 같은 순서로 건 express 앱', () => {
  // 작은 한도로 바꿔 경계를 빨리 잰다. 전역 파서 한도는 그보다 작게 둔다.
  const LARGE = 4 * 1024;
  const GLOBAL = 1024;

  function buildApp() {
    const app = express();
    app.use(PROCEDURE_BOOK_ROUTE_PREFIX, createProcedureBookBodyParser(LARGE));
    app.use(...createGlobalBodyParsers(GLOBAL));
    app.all(/.*/, (req: Request, res: Response) => {
      res.json({ size: JSON.stringify(req.body ?? null).length });
    });
    app.use(
      (
        err: { status?: number },
        _req: Request,
        res: Response,
        _next: NextFunction,
      ) => {
        res.status(err.status ?? 500).json({ status: err.status });
      },
    );
    return app;
  }

  function bodyOf(bytes: number) {
    // {"definition":"xxx…"} 의 직렬화 길이가 bytes 가 되게 한다
    return { definition: 'x'.repeat(bytes - '{"definition":""}'.length) };
  }

  it('만들기 요청은 전역 한도를 넘어도 큰 한도 안이면 받는다', async () => {
    const res = await request(buildApp())
      .post(PROCEDURE_BOOK_ROUTE_PREFIX)
      .send(bodyOf(3 * 1024));
    expect(res.status).toBe(200);
  });

  it('초안 저장 요청이 큰 한도를 넘으면 413 이다', async () => {
    const res = await request(buildApp())
      .patch(`${PROCEDURE_BOOK_ROUTE_PREFIX}/${ID}`)
      .send(bodyOf(LARGE + 1));
    expect(res.status).toBe(413);
  });

  it('가져오기 요청도 큰 한도를 쓴다', async () => {
    const res = await request(buildApp())
      .post(`${PROCEDURE_BOOK_ROUTE_PREFIX}/${ID}/import`)
      .send(bodyOf(3 * 1024));
    expect(res.status).toBe(200);
  });

  it('절차집의 다른 요청(불러오기)은 전역 한도를 따른다', async () => {
    const res = await request(buildApp())
      .post(`${PROCEDURE_BOOK_ROUTE_PREFIX}/${ID}/versions/1/restore`)
      .send(bodyOf(2 * 1024));
    expect(res.status).toBe(413);
  });

  it('절차집 밖 경로는 전역 한도를 따른다', async () => {
    const res = await request(buildApp())
      .post('/api/workflows')
      .send(bodyOf(2 * 1024));
    expect(res.status).toBe(413);
  });
});
