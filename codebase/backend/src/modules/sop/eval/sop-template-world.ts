/**
 * SOP 템플릿 시나리오의 픽스처 세계. Cafe24 쇼핑몰 CS 표준 절차집 템플릿(`cafe24-cs-standard`)을 컴파일하고, Cafe24 응답
 * 픽스처(`fixtures/template/cafe24.yaml`)와 골든셋 principal 표를 읽는다.
 * 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「파일 구성」 · 「재생 규칙」, `CLE-SOP-EVAL` 「실제 모델 평가」.
 *
 * - principal 은 골든셋과 같은 `principals.yaml` 이다. 템플릿 바인딩은 회원 ID 출처를 확인하므로 identity 의 `source` 를
 *   픽스처 쇼핑몰(`{ service: cafe24, mallId }`)로 둔다.
 * - 주문일은 「오늘」로부터의 일수 오프셋이다. 오늘({@link SOP_TEMPLATE_NOW})의 KST 날짜에 오프셋을 더한 날의 KST 자정
 *   (`2026-12-07T00:00:00+09:00` 형식)으로 편다.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import {
  compileProcedureBook,
  type CompiledProcedureBook,
} from '../book/procedure-book-compile';
import { createBindingOperationLookup } from '../book/procedure-book-binding-metadata';
import { findProcedureBookTemplate } from '../templates/procedure-book-templates';
import { SOP_GOLDEN_EVAL_DIR } from './sop-golden-scenario';
import {
  loadSopEvalPrincipals,
  type SopEvalToolsOptions,
  type SopEvalWorld,
} from './sop-eval-shared';
import { SopTemplateTools } from './sop-template-tools';

/** 템플릿 시나리오가 쓰는 절차집 템플릿 */
export const SOP_TEMPLATE_ID = 'cafe24-cs-standard';

/** 템플릿 하네스의 「오늘」. KST 2026-12-12 정오다. 픽스처 머리말 예시와 템플릿 대본의 날짜가 이 날을 기준으로 한다 */
export const SOP_TEMPLATE_NOW = new Date('2026-12-12T03:00:00.000Z');

const KST_OFFSET_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;

const responseRow = z.record(z.string(), z.unknown());

const fixtureSchema = z.object({
  mallId: z.string().min(1),
  orders: z.array(
    z.object({
      orderDateOffset: z.number().int(),
      order: responseRow.and(
        z.object({ order_id: z.string(), member_id: z.string() }),
      ),
      items: z.array(responseRow),
      shipments: z.array(responseRow),
    }),
  ),
  products: z.array(responseRow.and(z.object({ product_no: z.number() }))),
});

/** 픽스처 원본. 주문일 오프셋을 펴기 전이다. */
export type SopTemplateRawData = z.infer<typeof fixtureSchema>;

/** 주문 하나의 Cafe24 응답 행. 주문 행에는 `order_date` 가 있다. */
export interface SopTemplateOrder {
  order: Record<string, unknown> & { order_id: string; member_id: string };
  items: Record<string, unknown>[];
  shipments: Record<string, unknown>[];
}

/** 날짜를 편 픽스처. 픽스처 도구가 품목 행을 제자리에서 바꾸므로 시나리오마다 새로 만든다. */
export interface SopTemplateData {
  mallId: string;
  orders: SopTemplateOrder[];
  products: Record<string, unknown>[];
}

export interface SopTemplateWorld extends SopEvalWorld {
  raw: SopTemplateRawData;
  /** 템플릿 세계의 픽스처 도구는 `SopTemplateTools` 다. 패리티 테스트가 응답 생성(`respond`)을 직접 쓴다 */
  createTools(options: SopEvalToolsOptions): SopTemplateTools;
}

/** `now` 의 KST 날짜에 `offsetDays` 를 더한 날의 KST 자정. Cafe24 `order_date` 형식이다. */
export function sopTemplateOrderDate(now: Date, offsetDays: number): string {
  const day = new Date(now.getTime() + KST_OFFSET_MS + offsetDays * DAY_MS)
    .toISOString()
    .slice(0, 10);
  return `${day}T00:00:00+09:00`;
}

/** 주문일 오프셋을 `now` 기준 `order_date` 로 펴고 행을 모두 복사한다. */
export function resolveSopTemplateData(
  raw: SopTemplateRawData,
  now: Date = SOP_TEMPLATE_NOW,
): SopTemplateData {
  return {
    mallId: raw.mallId,
    orders: raw.orders.map((entry) => ({
      order: {
        ...structuredClone(entry.order),
        order_date: sopTemplateOrderDate(now, entry.orderDateOffset),
      },
      items: structuredClone(entry.items),
      shipments: structuredClone(entry.shipments),
    })),
    products: structuredClone(raw.products),
  };
}

/** 템플릿 정의를 승인 버전처럼 컴파일한다. */
export function loadSopTemplateBook(): CompiledProcedureBook {
  const template = findProcedureBookTemplate(SOP_TEMPLATE_ID);
  if (!template) {
    throw new Error(`절차집 템플릿이 없습니다: ${SOP_TEMPLATE_ID}`);
  }
  return compileProcedureBook(template.definition);
}

export function loadSopTemplateWorld(
  dir = SOP_GOLDEN_EVAL_DIR,
): SopTemplateWorld {
  const raw = fixtureSchema.parse(
    parse(readFileSync(join(dir, 'fixtures/template/cafe24.yaml'), 'utf8')),
  );
  // operation 메타데이터 표는 시나리오마다 만들지 않고 세계에서 하나를 같이 쓴다. 읽기만 한다.
  const operations = createBindingOperationLookup();
  return {
    raw,
    principals: loadSopEvalPrincipals(dir, {
      service: 'cafe24',
      mallId: raw.mallId,
    }),
    book: loadSopTemplateBook(),
    now: SOP_TEMPLATE_NOW,
    createTools: ({ now, bookOf, roles }) =>
      new SopTemplateTools(
        resolveSopTemplateData(raw, now),
        bookOf,
        roles,
        operations,
      ),
  };
}
