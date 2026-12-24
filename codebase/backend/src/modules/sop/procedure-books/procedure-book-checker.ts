import { Injectable } from '@nestjs/common';
import {
  type BindingOperationLookup,
  checkProcedureBook,
  type ProcedureBookCheckResult,
  type ProcedureBookDefinition,
} from '../book';
import { createBindingOperationLookup } from '../book/procedure-book-binding-metadata';
import { sopRelationMaxHops } from '../sop-limits.config';

/**
 * 승인 검증(정의 검사 + 바인딩 검사). 근거: NERV `CLE-SOP-BOOK-CHECK` 「언제 도는가」.
 *
 * 초안 저장 · 가져오기 · 불러오기 응답의 `check`, 검증 요청, 승인이 모두 이 검사 하나를 쓴다. 모델 · 연결 · 외부 API 를
 * 부르지 않고 정의 · 서버의 operation 메타데이터 · 관계 깊이 설정(`SOP_RELATION_MAX_HOPS`)만 본다(REQ-SOPBOOK-012).
 * 메타데이터 표는 프로세스 안에서 바뀌지 않으므로 한 번만 만든다. 관계 깊이는 runner 가 턴마다 받는 값과 같은 함수로
 * 읽어서 승인 검증이 본 개념과 runner 가 찾는 절차가 같다.
 */
@Injectable()
export class ProcedureBookChecker {
  private readonly operations: BindingOperationLookup =
    createBindingOperationLookup();

  check(definition: ProcedureBookDefinition): ProcedureBookCheckResult {
    return checkProcedureBook(definition, {
      operations: this.operations,
      relationMaxHops: sopRelationMaxHops(),
    });
  }
}
