import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sopAgentNodeConfigSchema } from '../../nodes/ai/sop-agent/sop-agent.schema';
import { bindingSchema } from './book/procedure-book-definition.schema';
import { SOP_CONNECTION_SERVICES } from './sop-connections';

/**
 * 연결 서비스 유형 목록(`SOP_CONNECTION_SERVICES`)과 그 목록을 따라야 하는 자리의 대조.
 *
 * 어댑터 · 승인 검사 · 노드 설정의 연결 칸은 목록에서 뽑은 매핑 타입이라 빠지면 타입 오류가 난다. 여기서는 타입으로 잇지
 * 못한 자리, 곧 바인딩 형식의 판별 유니온과 프런트엔드 사본을 본다. 두 패키지가 함께 쓰는 모듈이 없어서 프런트엔드 파일은
 * 가져오지 않고 원문에서 목록 리터럴을 읽는다(`node-integration-refs.spec.ts` 와 같은 방식).
 */
describe('SOP_CONNECTION_SERVICES', () => {
  const sorted = (items: readonly string[]) => [...items].sort();

  it('바인딩 형식이 받는 서비스와 같다', () => {
    const services = bindingSchema.options.map(
      (option) => option.shape.service.value,
    );
    expect(sorted(services)).toEqual(sorted(SOP_CONNECTION_SERVICES));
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

    it('바인딩 편집기에서 고르는 서비스와 같다', () => {
      const services = frontendList(
        'procedure-book/binding-model.ts',
        'BINDING_SERVICES',
      );
      expect(sorted(services)).toEqual(sorted(SOP_CONNECTION_SERVICES));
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
