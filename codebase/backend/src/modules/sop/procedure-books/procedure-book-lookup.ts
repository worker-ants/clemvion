import type { Repository } from 'typeorm';
import type { ProcedureBook } from './entities/procedure-book.entity';
import { procedureBookNotFound } from './procedure-book-exceptions';

/** 절차집이 현재 워크스페이스에 있는지만 본다. 초안(최대 1MB)은 읽지 않는다. 없으면 404 다. */
export async function assertProcedureBookExists(
  repository: Repository<ProcedureBook>,
  id: string,
  workspaceId: string,
): Promise<void> {
  const book = await repository.findOne({
    where: { id, workspaceId },
    select: { id: true },
  });
  if (!book) throw procedureBookNotFound();
}
