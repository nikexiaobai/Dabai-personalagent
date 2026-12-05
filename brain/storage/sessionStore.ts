import { closeDb } from './db.ts';
import { agentRepo } from './repos/agentRepo.ts';
import { approvalRepo } from './repos/approvalRepo.ts';
import { memoryRepo } from './repos/memoryRepo.ts';
import { messageRepo } from './repos/messageRepo.ts';
import { sessionRepo } from './repos/sessionRepo.ts';
import { taskRepo } from './repos/taskRepo.ts';

export { agentRepo, approvalRepo, memoryRepo, messageRepo, sessionRepo, taskRepo };

/**
 * 存储层聚合门面（Facade）：
 * - 底层按「连接 db.ts / 建表迁移 schema.ts / 领域仓储 repos/*」严格分层解耦
 * - 对外保持统一 sessionStore 入口，兼容现有全部业务调用与单测；新代码亦可按需直接引入单个 Repo
 */
export const sessionStore = {
  ...agentRepo,
  ...sessionRepo,
  ...messageRepo,
  ...approvalRepo,
  ...memoryRepo,
  ...taskRepo,
  close: closeDb,
};
