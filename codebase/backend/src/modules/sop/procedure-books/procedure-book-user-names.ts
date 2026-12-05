import { In, type Repository } from 'typeorm';
import type { User } from '../../users/entities/user.entity';
import type { UserNames } from './procedure-book-presenter';

/** 응답의 사용자 참조(`updatedBy` · `approvedBy`)에 쓸 이름을 한 번에 읽는다. 같은 ID 는 한 번만 묻는다. */
export async function findProcedureBookUserNames(
  userRepository: Repository<User>,
  ids: readonly string[],
): Promise<UserNames> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const users = await userRepository.find({
    where: { id: In(unique) },
    select: { id: true, name: true },
  });
  return new Map(users.map((user) => [user.id, user.name]));
}
