/**
 * SOP 골든셋 픽스처 세계. 가상 고객 · 주문 · 쿠폰 · 상품, 대본 고객 이름 → principal 표, 픽스처 절차집을 읽는다.
 * principal 표의 항목마다 identity 와 픽스처 역할(`roles`)을 나눠 담는다. identity 는 턴 컨텍스트의 principal 이 되고
 * 역할은 픽스처 도구가 principal 에 붙인다.
 * 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「파일 구성」 · 「재생 규칙」 · 「픽스처 역할」.
 *
 * 날짜는 「오늘」로부터의 일수로 적혀 있다. 하네스는 고정한 오늘({@link SOP_GOLDEN_NOW})로 날짜를 펴서 조건(구매 14일
 * 이내 등)이 돌리는 날에 따라 흔들리지 않게 한다. 오늘은 agent-demo 하네스의 기준 시각을 그대로 쓴다.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import {
  compileProcedureBook,
  type CompiledProcedureBook,
} from '../book/procedure-book-compile';
import { importProcedureBookYaml } from '../book/procedure-book-yaml';
import type { SopToolPort } from '../runner/sop-runner.ports';
import { SOP_GOLDEN_EVAL_DIR } from './sop-golden-scenario';
import {
  SopGoldenTools,
  type SopGoldenInjectedFailure,
} from './sop-golden-tools';

/** 하네스의 「오늘」. agent-demo `createHarness` 의 기준 시각과 같다. */
export const SOP_GOLDEN_NOW = new Date('2026-09-08T09:00:00.000Z');

const customerSchema = z.object({
  id: z.string(),
  name: z.string(),
  등급: z.string().optional(),
  적립금: z.number().optional(),
  계정상태: z.string().optional(),
});

const productSchema = z.object({
  상품: z.string(),
  제품군: z.string(),
  재고: z.number(),
  가격: z.number(),
});

const couponSchema = z.object({
  코드: z.string(),
  customerId: z.string(),
  이름: z.string(),
  할인: z.number(),
  만료일Offset: z.number().int(),
  상태: z.string(),
});

const orderSchema = z.object({
  주문번호: z.string(),
  customerId: z.string(),
  구매일Offset: z.number().int(),
  보증만료일Offset: z.number().int(),
  상품: z.string(),
  결제수단: z.string(),
  상태: z.string(),
  금액: z.number().optional(),
  수량: z.number().optional(),
  운송장: z.string().optional(),
  배송지: z.string().optional(),
});

const customersFileSchema = z.object({
  customers: z.array(customerSchema),
  products: z.array(productSchema),
  coupons: z.array(couponSchema),
  orders: z.array(orderSchema),
});

const principalsFileSchema = z.object({
  principals: z.record(
    z.string(),
    z.object({
      userId: z.string(),
      verified: z.boolean(),
      method: z.string(),
      source: z.null(),
      roles: z.array(z.string()).min(1),
    }),
  ),
});

export type SopGoldenCustomer = z.infer<typeof customerSchema>;
export type SopGoldenProduct = z.infer<typeof productSchema>;

export interface SopGoldenCoupon extends Omit<
  z.infer<typeof couponSchema>,
  '만료일Offset'
> {
  만료일: string;
}

export interface SopGoldenOrder extends Omit<
  z.infer<typeof orderSchema>,
  '구매일Offset' | '보증만료일Offset'
> {
  구매일: string;
  보증만료일: string;
}

/** 날짜를 편 픽스처. 픽스처 도구가 행을 제자리에서 바꾸므로 시나리오마다 새로 만든다. */
export interface SopGoldenData {
  customers: SopGoldenCustomer[];
  products: SopGoldenProduct[];
  coupons: SopGoldenCoupon[];
  orders: SopGoldenOrder[];
}

/** 픽스처 원본. 날짜 오프셋을 펴기 전이다. */
export type SopGoldenRawData = z.infer<typeof customersFileSchema>;

/** 대본 고객 이름 하나의 identity 와 픽스처 역할 */
export interface SopGoldenPrincipal {
  /** 트리거 identity. 역할은 싣지 않는다 */
  identity: Record<string, unknown>;
  /** 픽스처 도구가 실행기 자리에서 돌려주는 역할(CLE-SOP-EVAL-GOLDEN 「픽스처 역할」) */
  roles: readonly string[];
}

/** 하네스가 시나리오마다 새로 만드는 픽스처 도구. 실행기 자리에서 대본 `failures` 도 받는다 */
export interface SopEvalTools extends SopToolPort {
  inject(failure: SopGoldenInjectedFailure): void;
}

export interface SopEvalToolsOptions {
  /** 「오늘」. 픽스처 날짜 오프셋을 이 시각으로 편다 */
  now: Date;
  /** 승인 버전 id → 절차집. 모르는 버전이면 `null` */
  bookOf: (versionId: string) => CompiledProcedureBook | null;
  /** 시나리오 principal 의 픽스처 역할 */
  roles: readonly string[];
}

/**
 * 하네스가 시나리오를 돌리는 픽스처 세계. 골든셋 세계와 템플릿 세계(`sop-template-world.ts`)가 이 모양이다.
 * 하네스는 세계마다 다른 것(절차집 · 오늘 · 픽스처 도구)을 여기서 받는다.
 */
export interface SopEvalWorld {
  /** 대본 고객 이름 → identity · 픽스처 역할 */
  principals: Record<string, SopGoldenPrincipal>;
  book: CompiledProcedureBook;
  /** 하네스의 「오늘」. 날짜 조건과 픽스처 날짜가 이 시각을 기준으로 한다 */
  now: Date;
  /** 시나리오 하나의 픽스처 도구. 행을 제자리에서 바꾸므로 시나리오마다 새로 만든다 */
  createTools(options: SopEvalToolsOptions): SopEvalTools;
}

/** 시나리오가 함께 쓰는 읽기 전용 골든셋 픽스처 */
export interface SopGoldenWorld extends SopEvalWorld {
  raw: SopGoldenRawData;
}

function isoDay(now: Date, offsetDays: number): string {
  return new Date(now.getTime() + offsetDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** 날짜 오프셋을 `now` 기준 날짜(`YYYY-MM-DD`)로 펴고 행을 모두 복사한다. */
export function resolveSopGoldenData(
  raw: SopGoldenRawData,
  now: Date = SOP_GOLDEN_NOW,
): SopGoldenData {
  return {
    customers: raw.customers.map((row) => ({ ...row })),
    products: raw.products.map((row) => ({ ...row })),
    coupons: raw.coupons.map(({ 만료일Offset, ...rest }) => ({
      ...rest,
      만료일: isoDay(now, 만료일Offset),
    })),
    orders: raw.orders.map(({ 구매일Offset, 보증만료일Offset, ...rest }) => ({
      ...rest,
      구매일: isoDay(now, 구매일Offset),
      보증만료일: isoDay(now, 보증만료일Offset),
    })),
  };
}

/** 픽스처 절차집(`book.yaml` · `knowledge.yaml`)을 가져오기 형식으로 읽어 컴파일한다. */
export function loadSopGoldenBook(
  dir = SOP_GOLDEN_EVAL_DIR,
): CompiledProcedureBook {
  const result = importProcedureBookYaml(
    ['fixtures/book.yaml', 'fixtures/knowledge.yaml'].map((name) => ({
      name,
      content: readFileSync(join(dir, name), 'utf8'),
    })),
  );
  if (!result.ok) {
    throw new Error(
      `픽스처 절차집을 읽지 못했습니다: ${JSON.stringify(result.errors)}`,
    );
  }
  return compileProcedureBook(result.definition);
}

/**
 * 대본 고객 이름 → identity · 픽스처 역할 표(`principals.yaml`)를 읽는다.
 *
 * @param source identity 의 회원 ID 출처(`source`)를 이 값으로 바꾼다. 템플릿 세계가 픽스처 쇼핑몰을 넣는다.
 *   주지 않으면 파일 값(`null`) 그대로다
 */
export function loadSopGoldenPrincipals(
  dir = SOP_GOLDEN_EVAL_DIR,
  source?: { service: 'cafe24'; mallId: string },
): Record<string, SopGoldenPrincipal> {
  const principals = principalsFileSchema.parse(
    parse(readFileSync(join(dir, 'fixtures/principals.yaml'), 'utf8')),
  ).principals;
  return Object.fromEntries(
    Object.entries(principals).map(([name, { roles, ...identity }]) => [
      name,
      {
        identity: source === undefined ? identity : { ...identity, source },
        roles,
      },
    ]),
  );
}

export function loadSopGoldenWorld(dir = SOP_GOLDEN_EVAL_DIR): SopGoldenWorld {
  const raw = customersFileSchema.parse(
    parse(readFileSync(join(dir, 'fixtures/customers.yaml'), 'utf8')),
  );
  return {
    raw,
    principals: loadSopGoldenPrincipals(dir),
    book: loadSopGoldenBook(dir),
    now: SOP_GOLDEN_NOW,
    createTools: ({ now, bookOf, roles }) =>
      new SopGoldenTools(resolveSopGoldenData(raw, now), bookOf, roles),
  };
}
