/**
 * 절차집 템플릿 목록. 근거: NERV `CLE-SOP-BOOK` 「템플릿」(REQ-SOPBOOK-034), `CLE-SOP-BOOK-UI` 「템플릿」 · 「API」.
 *
 * 템플릿 정의의 정본은 이 폴더의 서버 코드 파일이다. 런타임 이미지는 빌드 결과(`dist`)만 담으므로 YAML 자산이 아니라 TS 모듈로 둔다.
 * 템플릿으로 만들면 정의를 초안으로 복사하고 승인 버전은 만들지 않는다(`ProcedureBooksService.create`).
 */
import {
  normalizeProcedureBookDefinition,
  procedureBookServices,
  type ProcedureBookBinding,
  type ProcedureBookDefinition,
} from '../book';
import { CAFE24_CS_STANDARD_DEFINITION } from './cafe24-cs-standard';

/** 템플릿 하나. `services` 는 정의의 바인딩이 쓰는 서비스 유형이다. */
export interface ProcedureBookTemplate {
  key: string;
  name: string;
  services: ProcedureBookBinding['service'][];
  definition: ProcedureBookDefinition;
}

/** 템플릿 목록 응답의 한 항목. 정의는 싣지 않는다. */
export type ProcedureBookTemplateSummary = Omit<
  ProcedureBookTemplate,
  'definition'
>;

/**
 * 정의를 정규형으로 바꿔 템플릿을 만든다. 템플릿 정의는 코드에 고정된 값이라 구조가 틀리면 프로그래밍 오류다.
 * 모듈을 읽을 때 바로 던져 서버가 틀린 템플릿으로 뜨지 않게 한다.
 */
function defineTemplate(
  key: string,
  name: string,
  input: unknown,
): ProcedureBookTemplate {
  const result = normalizeProcedureBookDefinition(input);
  if (!result.ok) {
    throw new Error(
      `절차집 템플릿 ${key} 의 정의 구조가 틀렸습니다: ${JSON.stringify(result.errors)}`,
    );
  }
  return {
    key,
    name,
    services: procedureBookServices(result.definition),
    definition: result.definition,
  };
}

const TEMPLATES: readonly ProcedureBookTemplate[] = [
  defineTemplate(
    'cafe24-cs-standard',
    'Cafe24 쇼핑몰 CS 표준 절차집',
    CAFE24_CS_STANDARD_DEFINITION,
  ),
];

/** 템플릿 목록. 정의 없이 키 · 이름 · 서비스 유형만 준다. */
export function listProcedureBookTemplates(): ProcedureBookTemplateSummary[] {
  return TEMPLATES.map(({ key, name, services }) => ({
    key,
    name,
    services: [...services],
  }));
}

/**
 * 키로 템플릿을 찾는다. 없으면 `undefined` 다. 돌려주는 정의는 복사본이라 호출한 쪽이 고쳐도 다음 호출에 남지 않는다.
 */
export function findProcedureBookTemplate(
  key: string,
): ProcedureBookTemplate | undefined {
  const template = TEMPLATES.find((item) => item.key === key);
  if (!template) return undefined;
  return {
    ...template,
    services: [...template.services],
    definition: structuredClone(template.definition),
  };
}
