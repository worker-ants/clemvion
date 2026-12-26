import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sopAgentNodeConfigSchema } from '../../nodes/ai/sop-agent/sop-agent.schema';
import type { BindingFixture } from './book/__test-utils__/binding-example-tools';
import type { BindingOperationLookup } from './book/procedure-book-binding-operations';
import { EMAIL_RESULT } from './book/procedure-book-check-binding-example';
import { checkProcedureBookBindings } from './book/procedure-book-check-bindings';
import { normalizeProcedureBookDefinition } from './book/procedure-book-definition';
import { bindingSchema } from './book/procedure-book-definition.schema';
import {
  SOP_CONNECTION_SERVICES,
  type SopConnectionService,
} from './sop-connections';

/**
 * 연결 서비스 유형 목록(`SOP_CONNECTION_SERVICES`)과 그 목록을 따라야 하는 자리의 대조.
 *
 * 어댑터 · 승인 검사 · 노드 설정의 연결 칸은 목록에서 뽑은 매핑 타입이라 빠지면 타입 오류가 난다. 여기서는 타입으로 잇지
 * 못한 자리, 곧 바인딩 형식의 판별 유니온과 프런트엔드 사본(서비스 목록과 이메일 · 웹훅의 값)을 본다. 두 패키지가 함께 쓰는 모듈이 없어서 프런트엔드 파일은
 * 가져오지 않고 원문에서 목록 리터럴을 읽는다(`node-integration-refs.spec.ts` 와 같은 방식).
 */
describe('SOP_CONNECTION_SERVICES', () => {
  const sorted = (items: readonly string[]) => [...items].sort();

  // 워크플로우 바인딩에는 연결이 없다. 부를 워크플로우는 노드가 이름표로 고른다(CLE-SOP-TOOL-SERVICE-WF).
  it('바인딩 형식이 받는 서비스에서 워크플로우를 뺀 것과 같다', () => {
    const services = bindingSchema.options.map(
      (option) => option.shape.service.value,
    );
    expect(sorted(services)).toEqual(
      sorted([...SOP_CONNECTION_SERVICES, 'workflow']),
    );
  });

  it('노드 설정의 연결 칸과 같다', () => {
    const connections = sopAgentNodeConfigSchema.shape.connections
      .unwrap()
      .unwrap();
    expect(Object.keys(connections.shape)).toEqual([
      ...SOP_CONNECTION_SERVICES,
    ]);
  });

  describe('프런트엔드 사본', () => {
    const FRONTEND = join(__dirname, '../../../../frontend/src/components');

    /** `const <name> = [ "a", "b" ] as const` 리터럴의 문자열 원소. 프런트가 이 모양을 바꾸면 여기서 실패한다. */
    function frontendList(file: string, name: string): string[] {
      const source = readFileSync(join(FRONTEND, file), 'utf8');
      const literal = new RegExp(
        `const\\s+${name}\\s*=\\s*\\[([^\\]]*)\\]\\s*as const`,
      ).exec(source);
      if (!literal) {
        throw new Error(
          `${file} 에서 ${name} 의 배열 리터럴을 찾지 못했다. 모양이 바뀌었으면 이 시험의 패턴을 고친다`,
        );
      }
      return [...literal[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
    }

    /** `const <name> = <식>;` 의 식. 편집기 모델에서 읽는다. */
    function editorValue(name: string): string {
      const source = readFileSync(
        join(FRONTEND, 'procedure-book/binding-model.ts'),
        'utf8',
      );
      const found = new RegExp(`const\\s+${name}\\b[^=]*=\\s*([^;]+);`).exec(
        source,
      );
      if (!found) {
        throw new Error(
          `binding-model.ts 에서 ${name} 를 찾지 못했다. 모양이 바뀌었으면 이 시험의 패턴을 고친다`,
        );
      }
      return found[1];
    }

    it('이메일 받는 주소의 최대 개수가 바인딩 형식의 한도와 같다', () => {
      const max = Number(editorValue('MAX_EMAIL_RECIPIENTS'));
      const accepts = (count: number) =>
        bindingSchema.safeParse({
          service: 'email',
          params: {
            to: Array.from({ length: count }, () => 'cs@shop.example'),
            subject: 'subject',
            text: 'text',
          },
        }).success;
      expect([accepts(max), accepts(max + 1)]).toEqual([true, false]);
    });

    it('이메일 결과의 모양이 승인 검사가 보는 모양과 같다', () => {
      const quoted = editorValue('EMAIL_RESULT').replace(/(\w+):/g, '"$1":');
      expect(JSON.parse(quoted)).toEqual(EMAIL_RESULT);
    });

    it('늘 밖으로 보내는 서비스가 승인 검사의 부수효과 판정과 같다', () => {
      // 서비스마다 상태를 바꾸지 않는 호출이다. 그래도 읽기 계약에서 막히면 늘 밖으로 보내는 서비스다.
      const harmless: Record<SopConnectionService, BindingFixture> = {
        http: { service: 'http', method: 'GET', path: '/orders' },
        cafe24: { service: 'cafe24', operation: 'read_only' },
        makeshop: { service: 'makeshop', operation: 'read_only' },
        email: {
          service: 'email',
          params: { to: ['cs@shop.example'], subject: 's', text: 't' },
        },
        webhook: { service: 'webhook', params: { body: { event: 'e' } } },
        mcp: { service: 'mcp', operation: 'read_only' },
      };
      const operations: BindingOperationLookup = {
        describe: () => ({
          fields: {},
          requiredFields: [],
          constraints: [],
          effect: 'read',
          restrictedApproval: false,
        }),
      };
      const sending = SOP_CONNECTION_SERVICES.filter((service) => {
        const parsed = normalizeProcedureBookDefinition({
          formatVersion: 1,
          tools: [{ id: 'probe', type: 'read', binding: harmless[service] }],
        });
        if (!parsed.ok)
          throw new Error(`픽스처가 형식에 맞지 않는다: ${service}`);
        return checkProcedureBookBindings(
          parsed.definition,
          operations,
        ).issues.some((issue) => issue.code === 'binding-side-effect');
      });
      const listed = [
        ...editorValue('SENDING_SERVICES').matchAll(/"([a-z0-9_]+)"/g),
      ].map((match) => match[1]);
      expect(sorted(listed)).toEqual(sorted(sending));
    });

    it('바인딩 편집기에서 고르는 서비스에서 연결이 없는 workflow 를 뺀 것과 같다', () => {
      const services = frontendList(
        'procedure-book/binding-model.ts',
        'BINDING_SERVICES',
      );
      expect(sorted(services)).toEqual(
        sorted([...SOP_CONNECTION_SERVICES, 'workflow']),
      );
    });

    it('노드 설정 패널의 연결 칸과 순서까지 같다', () => {
      expect(
        frontendList(
          'editor/settings-panel/node-configs/sop-agent-config.tsx',
          'CONNECTION_SERVICES',
        ),
      ).toEqual([...SOP_CONNECTION_SERVICES]);
    });
  });
});
