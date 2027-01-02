/**
 * Cafe24 Admin API — planned (yet-to-be-implemented) operations.
 *
 * SoT for these rows lives in `codebase/api-catalogs/cafe24/<resource>.md`
 * as `status: planned`. This file is the backend mirror that ships through
 * `GET /nodes/definitions` so the frontend Operation select can show
 * 'planned' items as disabled + '지원 예정' badge.
 *
 * Drift is caught by `catalog-sync.spec.ts` — adding/removing a planned row
 * in the catalog MD requires the same change here.
 */

import type { Cafe24Resource } from './types.js';

export interface Cafe24PlannedOperationEntry {
  id: string;
  // `label` 필드는 frontend i18n dict 이주 (2026-05-28).
  // SoT: spec/conventions/cafe24-api-metadata.md §7.5.
  paginated?: boolean;
}

export const CAFE24_PLANNED_BY_RESOURCE: Record<
  Cafe24Resource,
  readonly Cafe24PlannedOperationEntry[]
> = {
  // 2026-05-21 에 18 resource 를 모두 supported 로 올렸다. 2027-01-02 에 공식 문서에서 다시 확인한
  // 세 행(mains 수정 · 삭제, Apple 로그인 연동 수정)을 planned 로 올렸다.
  // 근거: `codebase/api-catalogs/cafe24/_overview.md` Rationale 의 G-3l 정정.
  // Final 6 store rows — `privacy_{boards,join,orders}_{get,update}` —
  // shipped here; catalog row 의 `planned → supported` 승격은
  // `codebase/api-catalogs/cafe24/store.md` 참조.
  store: [{ id: 'socials_apple_update' }],
  product: [],
  order: [],
  customer: [],
  community: [],
  design: [],
  promotion: [],
  application: [],
  category: [{ id: 'mains_update' }, { id: 'mains_delete' }],
  collection: [],
  supply: [],
  shipping: [],
  salesreport: [],
  personal: [],
  privacy: [],
  mileage: [],
  notification: [],
  translation: [],
};
