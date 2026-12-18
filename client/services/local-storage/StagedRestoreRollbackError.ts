/** 恢复发布回滚未完成：暂存目录中的原始票据必须保留用于人工恢复。 */
export class StagedRestoreRollbackError extends Error {
  constructor(
    readonly stagingRoot: string,
    readonly originalError: unknown,
    readonly rollbackErrors: readonly unknown[],
  ) {
    super('恢复失败且自动回滚未完成，原始恢复副本已保留，请勿删除应用数据并联系支持人员');
    this.name = 'StagedRestoreRollbackError';
  }
}
