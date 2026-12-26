import { LocalTicketTrashOperations } from './ticketTrashOperations';

export { StagedRestoreRollbackError } from './StagedRestoreRollbackError';
export type { LocalTicketLegacyCloudFields } from './storagePaths';
export type { BatchDeleteResult, LocalTicketCreateInput, LocalTicketMutationContext, LocalTicketUpdateInput } from './serviceContracts';

/** 本地票据存储服务；队列、读屏障和索引写链由协调基类统一持有。 */
export class LocalTicketService extends LocalTicketTrashOperations {}

// 导出单例
export const localTicketService = new LocalTicketService();
