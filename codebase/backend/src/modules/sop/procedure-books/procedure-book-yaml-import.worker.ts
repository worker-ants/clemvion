import { parentPort } from 'node:worker_threads';
import { importProcedureBookYaml } from '../book/procedure-book-yaml';
import type {
  ProcedureBookYamlImportReply,
  ProcedureBookYamlImportRequest,
} from './procedure-book-yaml-import.protocol';

/**
 * 절차집 YAML 가져오기를 요청 스레드 밖에서 돌리는 워커. `ProcedureBookYamlImporter` 가 띄운다.
 * 받은 순서대로 하나씩 가져오고 요청 ID 를 붙여 결과를 돌려준다.
 *
 * 가져오기 모듈만 불러온다. Nest 모듈을 불러오지 않아서 워커가 빨리 뜬다.
 */

const port = parentPort;
if (port === null) {
  throw new Error('procedure book import worker must run in a worker thread');
}

port.on('message', (request: ProcedureBookYamlImportRequest) => {
  let reply: ProcedureBookYamlImportReply;
  try {
    reply = { id: request.id, result: importProcedureBookYaml(request.files) };
  } catch (err) {
    reply = {
      id: request.id,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  port.postMessage(reply);
});
