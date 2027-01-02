import {
  Body,
  Controller,
  Get,
  Logger,
  Param,
  Post,
  UploadedFile,
  UseInterceptors,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { registerRequestPipeline } from '../../bootstrap/request-pipeline';
import { GlobalExceptionFilter } from '../filters/http-exception.filter';
import { LoggingInterceptor } from '../interceptors/logging.interceptor';
import { AppLogger } from './app-logger';

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

@Controller('probe')
class ProbeController {
  private readonly logger = new Logger('Probe');

  @Get('fail')
  fail(): void {
    throw new Error('boom');
  }

  @Get('invitations/:token')
  invitation(@Param('token') token: string): { length: number } {
    return { length: token.length };
  }

  @Post('body')
  async body(@Body() body: { id: string }): Promise<object> {
    await new Promise((resolve) => setTimeout(resolve, 5));
    this.logger.log(`body ${body.id}`);
    return {};
  }

  @Post('file')
  @UseInterceptors(FileInterceptor('file'))
  file(@UploadedFile() file: { originalname: string }): object {
    this.logger.log(`file ${file.originalname}`);
    return {};
  }
}

@Controller()
class BodySizeController {
  @Post(['api/hooks/probe', 'api/procedure-books', 'api/other'])
  size(@Body() body: { text: string }): { length: number } {
    return { length: body.text.length };
  }
}

/** `main.ts` 와 같은 미들웨어 · 본문 파서 등록 함수를 부르고 인터셉터 · 필터를 붙인 앱. */
describe('요청 로그와 요청 ID', () => {
  let app: INestApplication;
  let lines: Record<string, unknown>[];
  let spies: jest.SpyInstance[];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController, BodySizeController],
      providers: [
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: APP_FILTER, useClass: GlobalExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false });
    app.useLogger(new AppLogger({ format: 'json', service: 'svc' }));
    registerRequestPipeline(app);
    const collect = (chunk: unknown): boolean => {
      for (const line of String(chunk).split('\n')) {
        if (line.startsWith('{"')) {
          lines.push(JSON.parse(line) as Record<string, unknown>);
        }
      }
      return true;
    };
    lines = [];
    spies = [process.stdout, process.stderr].map((stream) =>
      jest.spyOn(stream, 'write').mockImplementation(collect),
    );
    await app.init();
  });

  beforeEach(() => {
    lines = [];
  });

  afterAll(async () => {
    await app.close();
    spies.forEach((spy) => spy.mockRestore());
  });

  const find = (text: string): Record<string, unknown> => {
    const line = lines.find((l) => String(l.message).includes(text));
    if (!line) throw new Error(`no log line with ${text}`);
    return line;
  };

  it('에러 응답의 요청 ID 와 그 로그의 requestId 가 같다', async () => {
    const res = await request(app.getHttpServer())
      .get('/probe/fail')
      .set('X-Request-Id', 'from-client');
    const { requestId } = (res.body as { error: { requestId: string } }).error;
    expect(res.status).toBe(500);
    expect(requestId).toMatch(UUID_V4);
    expect(find('Unhandled exception')).toMatchObject({
      level: 'ERROR',
      requestId,
    });
  });

  it('본문을 읽은 뒤의 로그와 요청 로그에 같은 ID 가 붙고 요청끼리 섞이지 않는다', async () => {
    const agent = request(app.getHttpServer());
    await Promise.all(
      ['one', 'two', 'three'].map((id) =>
        agent.post('/probe/body').send({ id }),
      ),
    );
    const ids = ['one', 'two', 'three'].map(
      (id) => find(`body ${id}`).requestId as string,
    );
    expect(new Set(ids).size).toBe(3);
    const requestLogIds = lines
      .filter((l) => l.context === 'HTTP')
      .map((l) => l.requestId);
    expect([...requestLogIds].sort()).toEqual([...ids].sort());
  });

  it.each([
    ['웹훅', '/api/hooks/probe', 201],
    ['절차집 만들기', '/api/procedure-books', 201],
    ['그 밖', '/api/other', 413],
  ])('%s 경로의 본문 한도를 지킨다', async (_name, path, status) => {
    const res = await request(app.getHttpServer())
      .post(path)
      .send({ text: 'a'.repeat(200 * 1024) });
    expect(res.status).toBe(status);
  });

  it('파일을 올린 요청의 로그에도 ID 가 붙는다', async () => {
    await request(app.getHttpServer())
      .post('/probe/file')
      .attach('file', Buffer.alloc(200_000), 'a.bin')
      .expect(201);
    expect(find('file a.bin').requestId).toMatch(UUID_V4);
  });

  it('본문 파서가 거절한 요청도 응답과 로그의 ID 가 같다', async () => {
    const res = await request(app.getHttpServer())
      .post('/probe/body')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ id: 'x'.repeat(200_000) }));
    const { requestId } = (res.body as { error: { requestId: string } }).error;
    expect(res.status).toBe(413);
    expect(find(' 413: ').requestId).toBe(requestId);
  });

  it('요청 로그에 쿼리와 경로의 토큰을 남기지 않는다', async () => {
    await request(app.getHttpServer())
      .get('/probe/invitations/inv%2Babc?code=q-1&state=q-2')
      .expect(200);
    const message = String(find('/probe/invitations/').message);
    expect(message).toMatch(/^GET \/probe\/invitations\/\*\*\* 200 \d+ms$/);
  });
});
