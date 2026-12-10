/**
 * 테스트용 절차집. 정의 입력을 정규화하고 컴파일한다. agent-demo 픽스처도 같은 길로 읽는다.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  compileProcedureBook,
  type CompiledProcedureBook,
  importProcedureBookYaml,
  normalizeProcedureBookDefinition,
  type ProcedureBookDefinition,
  type ProcedureBookDefinitionInput,
} from '../../book';

export function normalizeTestDefinition(
  input: Omit<ProcedureBookDefinitionInput, 'formatVersion'>,
): ProcedureBookDefinition {
  const result = normalizeProcedureBookDefinition({
    formatVersion: 1,
    ...input,
  });
  if (!result.ok) {
    throw new Error(
      `테스트 정의가 틀렸습니다: ${JSON.stringify(result.errors)}`,
    );
  }
  return result.definition;
}

export function compileTestBook(
  input: Omit<ProcedureBookDefinitionInput, 'formatVersion'>,
): CompiledProcedureBook {
  return compileProcedureBook(normalizeTestDefinition(input));
}

const agentDemoDir = join(
  __dirname,
  '..',
  '..',
  'book',
  '__fixtures__',
  'agent-demo',
);

/** agent-demo 픽스처의 정규형 정의 */
export function loadAgentDemoDefinition(): ProcedureBookDefinition {
  const files = [
    'ontology/domain.yaml',
    'models/cs.yaml',
    'tools/catalog.yaml',
    'knowledge/docs.yaml',
  ].map((name) => ({
    name,
    content: readFileSync(join(agentDemoDir, name), 'utf8'),
  }));
  const imported = importProcedureBookYaml(files);
  if (!imported.ok) {
    throw new Error(
      `agent-demo 픽스처를 가져오지 못했습니다: ${JSON.stringify(imported.errors)}`,
    );
  }
  return imported.definition;
}
