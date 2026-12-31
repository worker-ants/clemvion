import { buildSystemContextSchemaFields } from './system-context-schema';

// 정본: CLE-NODE-AI-COMMON-CONTEXT 「시스템 컨텍스트 접두」의 「설정 필드」.

describe('system-context-schema', () => {
  describe('buildSystemContextSchemaFields', () => {
    it('returns includeSystemContext + systemContextSections with matching order/group', () => {
      const fields = buildSystemContextSchemaFields(42);
      expect(Object.keys(fields).sort()).toEqual([
        'includeSystemContext',
        'systemContextSections',
      ]);

      const includeMeta = fields.includeSystemContext.meta() as {
        ui: { order: number; group: string; widget: string };
      };
      const sectionsMeta = fields.systemContextSections.meta() as {
        ui: { order: number; group: string; widget: string };
      };
      expect(includeMeta.ui.order).toBe(42);
      expect(sectionsMeta.ui.order).toBe(43);
      expect(includeMeta.ui.group).toBe('System Context');
      expect(sectionsMeta.ui.group).toBe('System Context');
    });

    it('honours a custom group label', () => {
      const fields = buildSystemContextSchemaFields(10, 'Custom Group');
      const includeMeta = fields.includeSystemContext.meta() as {
        ui: { group: string };
      };
      expect(includeMeta.ui.group).toBe('Custom Group');
    });

    it('defaults: includeSystemContext=true, sections=["time","timezone"]', () => {
      const fields = buildSystemContextSchemaFields(0);
      const includeDefault = fields.includeSystemContext.parse(undefined);
      const sectionsDefault = fields.systemContextSections.parse(undefined);
      expect(includeDefault).toBe(true);
      expect(sectionsDefault).toEqual(['time', 'timezone']);
    });
  });
});
