import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { User } from '../../users/entities/user.entity';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { procedureBookNotFound } from '../procedure-books/procedure-book-exceptions';
import { assertProcedureBookExists } from '../procedure-books/procedure-book-lookup';
import { findProcedureBookUserNames } from '../procedure-books/procedure-book-user-names';
import { CreateSopScenarioDto } from './dto/create-sop-scenario.dto';
import {
  SopScenarioDto,
  SopScenarioListDto,
} from './dto/responses/sop-scenario-response.dto';
import { UpdateSopScenarioDto } from './dto/update-sop-scenario.dto';
import {
  type SopScenarioDefinition,
  sopScenarioDefinitionSchema,
} from './sop-scenario-definition';
import {
  scenarioDefinitionInvalid,
  scenarioLimitExceeded,
  scenarioNotFound,
  scenarioRevisionConflict,
} from './sop-scenario-exceptions';
import {
  presentScenario,
  presentScenarioListItem,
} from './sop-scenario-presenter';
import { SopScenario } from './sop-scenario.entity';
import {
  listFinishedResultRows,
  listScenarioRows,
  type SopScenarioScope,
} from './sop-scenario.query';
import { SOP_SCENARIO_LIMIT } from './sop-scenario.types';

function parseDefinition(definition: unknown): SopScenarioDefinition {
  const parsed = sopScenarioDefinitionSchema.safeParse(definition);
  if (!parsed.success) throw scenarioDefinitionInvalid(parsed.error);
  return parsed.data;
}

/** 수정 UPDATE 가 바꾸는 열 */
interface ScenarioUpdateSet {
  name?: string;
  definition?: SopScenarioDefinition;
}

/**
 * 시나리오의 저장과 조회. 근거: NERV `CLE-SOP-SCENARIO` REQ-SOPSCENARIO-001 · 013, 「상한」.
 *
 * 모든 요청은 절차집을 ID 와 현재 워크스페이스로 먼저 찾는다. 시나리오는 그 절차집으로 다시 거른다.
 */
@Injectable()
export class SopScenariosService {
  constructor(
    @InjectRepository(ProcedureBook)
    private readonly bookRepository: Repository<ProcedureBook>,
    @InjectRepository(SopScenario)
    private readonly scenarioRepository: Repository<SopScenario>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async list(scope: SopScenarioScope): Promise<SopScenarioListDto> {
    await this.assertBook(scope);
    const [rows, results] = await Promise.all([
      listScenarioRows(this.dataSource.manager, scope),
      listFinishedResultRows(this.dataSource.manager, scope),
    ]);
    const names = await findProcedureBookUserNames(
      this.userRepository,
      rows.map((row) => row.updatedBy),
    );
    return {
      items: rows.map((row) => presentScenarioListItem(row, results, names)),
    };
  }

  async get(scope: SopScenarioScope, id: string): Promise<SopScenarioDto> {
    await this.assertBook(scope);
    return this.present(scope, await this.requireScenario(scope, id));
  }

  /**
   * 절차집 행을 잠근 트랜잭션 안에서 수를 세고 만든다. 동시에 만들어도 상한을 넘지 않고 절차집 삭제와 겹쳐도 순서대로 돈다.
   */
  async create(
    scope: SopScenarioScope,
    userId: string,
    dto: CreateSopScenarioDto,
  ): Promise<SopScenarioDto> {
    const definition = parseDefinition(dto.definition);
    const { workspaceId, bookId: procedureBookId } = scope;
    const saved = await this.dataSource.transaction(async (manager) => {
      const book = await manager
        .getRepository(ProcedureBook)
        .createQueryBuilder('pb')
        .setLock('pessimistic_write')
        .select(['pb.id'])
        .where('pb.id = :id', { id: procedureBookId })
        .andWhere('pb.workspace_id = :workspaceId', { workspaceId })
        .getOne();
      if (!book) throw procedureBookNotFound();

      const scenarios = manager.getRepository(SopScenario);
      const count = await scenarios.countBy({ procedureBookId, workspaceId });
      if (count >= SOP_SCENARIO_LIMIT) throw scenarioLimitExceeded();
      return scenarios.save(
        scenarios.create({
          workspaceId,
          procedureBookId,
          name: dto.name,
          definition,
          revision: 1,
          createdBy: userId,
          updatedBy: userId,
        }),
      );
    });
    return this.present(scope, saved);
  }

  /**
   * `expectedRevision` 을 조건으로 건 UPDATE 한 문장으로 쓴다. 동시 요청 둘 가운데 하나만 이기고 진 쪽은 409 와 지금
   * revision 을 받는다. 바꿀 필드가 없으면 revision 만 견주고 쓰지 않는다.
   */
  async update(
    scope: SopScenarioScope,
    id: string,
    userId: string,
    dto: UpdateSopScenarioDto,
  ): Promise<SopScenarioDto> {
    const set: ScenarioUpdateSet = {};
    if (dto.name !== undefined) set.name = dto.name;
    if (dto.definition !== undefined) {
      set.definition = parseDefinition(dto.definition);
    }
    await this.assertBook(scope);
    if (Object.keys(set).length > 0) {
      await this.write(scope, id, userId, set, dto.expectedRevision);
      return this.present(scope, await this.requireScenario(scope, id));
    }
    const scenario = await this.requireScenario(scope, id);
    if (scenario.revision !== dto.expectedRevision) {
      throw scenarioRevisionConflict(scenario.revision);
    }
    return this.present(scope, scenario);
  }

  /** 결과 행은 FK 로 함께 지워진다. 도는 중인 시나리오 실행은 지워진 시나리오를 건너뛴다. */
  async remove(scope: SopScenarioScope, id: string): Promise<void> {
    await this.assertBook(scope);
    const { affected } = await this.scenarioRepository.delete(
      this.where(scope, id),
    );
    if (affected === 0) throw scenarioNotFound();
  }

  private async write(
    scope: SopScenarioScope,
    id: string,
    userId: string,
    set: ScenarioUpdateSet,
    expectedRevision: number,
  ): Promise<void> {
    const values = {
      ...set,
      revision: () => 'revision + 1',
      updatedBy: userId,
    };
    const { affected } = await this.scenarioRepository.update(
      { ...this.where(scope, id), revision: expectedRevision },
      // 정의 타입(zod 추론)을 `QueryDeepPartialEntity` 와 견주면 tsc 가 TS2589 로 멈춰 단언으로 건너뛴다. eslint 는 이
      // 단언을 불필요하다고 보므로 `--fix` 가 지우지 못하게 한다.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
      values as unknown as QueryDeepPartialEntity<SopScenario>,
    );
    if (affected !== 0) return;
    const current = await this.requireScenario(scope, id);
    throw scenarioRevisionConflict(current.revision);
  }

  private async present(
    scope: SopScenarioScope,
    scenario: SopScenario,
  ): Promise<SopScenarioDto> {
    const [results, names] = await Promise.all([
      listFinishedResultRows(this.dataSource.manager, scope, scenario.id),
      findProcedureBookUserNames(this.userRepository, [
        scenario.createdBy,
        scenario.updatedBy,
      ]),
    ]);
    return presentScenario(scenario, results, names);
  }

  private assertBook({ bookId, workspaceId }: SopScenarioScope): Promise<void> {
    return assertProcedureBookExists(this.bookRepository, bookId, workspaceId);
  }

  private where({ bookId, workspaceId }: SopScenarioScope, id: string) {
    return { id, procedureBookId: bookId, workspaceId };
  }

  private async requireScenario(
    scope: SopScenarioScope,
    id: string,
  ): Promise<SopScenario> {
    const scenario = await this.scenarioRepository.findOneBy(
      this.where(scope, id),
    );
    if (!scenario) throw scenarioNotFound();
    return scenario;
  }
}
