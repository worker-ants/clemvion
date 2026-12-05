import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { CreateProcedureBookDto } from './create-procedure-book.dto';
import { ExportProcedureBookQueryDto } from './export-procedure-book-query.dto';
import { ImportProcedureBookDto } from './import-procedure-book.dto';
import { ListProcedureBookVersionsQueryDto } from './list-procedure-book-versions-query.dto';
import { RestoreProcedureBookVersionDto } from './restore-procedure-book-version.dto';

/** 전역 ValidationPipe 와 같은 옵션(whitelist · forbidNonWhitelisted)으로 검사해 실패한 속성 경로를 모은다. */
async function failedPaths<T extends object>(
  cls: new () => T,
  plain: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, plain), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const paths: string[] = [];
  const walk = (list: ValidationError[], prefix: string) => {
    for (const error of list) {
      const path = prefix ? `${prefix}.${error.property}` : error.property;
      if (error.constraints) paths.push(path);
      walk(error.children ?? [], path);
    }
  };
  walk(errors, '');
  return paths;
}

const yamlFile = { name: 'book.yaml', content: 'formatVersion: 1\n' };

describe('CreateProcedureBookDto — files', () => {
  it('files 만 주면 받는다', async () => {
    expect(
      await failedPaths(CreateProcedureBookDto, {
        name: 'CS',
        files: [yamlFile],
      }),
    ).toEqual([]);
  });

  it('templateKey 와 files 를 함께 주면 400 이다', async () => {
    expect(
      await failedPaths(CreateProcedureBookDto, {
        name: 'CS',
        templateKey: 'cafe24-cs-standard',
        files: [yamlFile],
      }),
    ).toEqual(['files']);
  });

  it.each([
    ['빈 배열', []],
    ['null', null],
    ['이름 없는 파일', [{ content: 'a: 1' }]],
    ['내용이 문자열이 아닌 파일', [{ name: 'a.yaml', content: 1 }]],
  ])('files 가 %s 면 400 이다', async (_label, files) => {
    expect(
      (await failedPaths(CreateProcedureBookDto, { name: 'CS', files })).length,
    ).toBeGreaterThan(0);
  });
});

describe('ImportProcedureBookDto', () => {
  it('files 와 expectedRevision 을 받는다', async () => {
    expect(
      await failedPaths(ImportProcedureBookDto, {
        files: [yamlFile, { name: 'b.yml', content: '' }],
        expectedRevision: 3,
      }),
    ).toEqual([]);
  });

  it.each([
    ['expectedRevision 이 없으면', { files: [yamlFile] }, 'expectedRevision'],
    [
      'expectedRevision 이 0 이면',
      { files: [yamlFile], expectedRevision: 0 },
      'expectedRevision',
    ],
    ['files 가 없으면', { expectedRevision: 1 }, 'files'],
    ['files 가 비면', { files: [], expectedRevision: 1 }, 'files'],
    [
      '파일 이름이 비면',
      { files: [{ name: '', content: '' }], expectedRevision: 1 },
      'files.0.name',
    ],
  ])('%s 400 이다', async (_label, plain, path) => {
    expect(await failedPaths(ImportProcedureBookDto, plain)).toContain(path);
  });
});

describe('RestoreProcedureBookVersionDto', () => {
  it('expectedRevision 이 필요하다', async () => {
    expect(await failedPaths(RestoreProcedureBookVersionDto, {})).toEqual([
      'expectedRevision',
    ]);
    expect(
      await failedPaths(RestoreProcedureBookVersionDto, {
        expectedRevision: 2,
      }),
    ).toEqual([]);
  });
});

describe('ExportProcedureBookQueryDto', () => {
  it.each(['draft', '1', '42'])('version=%s 는 받는다', async (version) => {
    expect(await failedPaths(ExportProcedureBookQueryDto, { version })).toEqual(
      [],
    );
  });

  it.each([undefined, 'latest', '0', '-1', '1.5'])(
    'version=%j 는 400 이다',
    async (version) => {
      expect(
        await failedPaths(ExportProcedureBookQueryDto, { version }),
      ).toEqual(['version']);
    },
  );
});

describe('ListProcedureBookVersionsQueryDto', () => {
  it('페이지 · 정렬 쿼리를 받고 기본 정렬 컬럼은 version 이다', async () => {
    const dto = plainToInstance(ListProcedureBookVersionsQueryDto, {});
    expect(dto.sort).toBe('version');
    expect(dto.page).toBe(1);
    expect(dto.limit).toBe(20);
    expect(
      await failedPaths(ListProcedureBookVersionsQueryDto, {
        page: '2',
        limit: '10',
        sort: 'version',
        order: 'asc',
      }),
    ).toEqual([]);
  });

  it('검색어는 받지 않는다', async () => {
    expect(
      await failedPaths(ListProcedureBookVersionsQueryDto, { search: 'x' }),
    ).toEqual(['search']);
  });
});
