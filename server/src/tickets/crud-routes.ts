import express, { type Request, type Response } from 'express';
import { authMiddleware, getAuthenticatedUserId } from '../middleware/auth.js';
import {
  createTicket,
  deleteTicket,
  getSerializedTicket,
  permanentlyDeleteTicket,
  restoreTicket,
  updateTicket,
  TicketImageOwnershipError,
  type MutationResult,
} from './mutations.js';
import { getTicketDetail } from './query-service.js';
import { handleTicketRouteError, PRIVACY_NOTICE, routeId } from './http.js';

const router = express.Router();

function sendMutationError(res: Response, result: Extract<MutationResult, { kind: 'error' }>): void {
  res.status(result.status).json(result.body);
}

router.post('/', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const result = await createTicket({ req, userId }, req.body);
    if (result.kind === 'error') {
      sendMutationError(res, result);
      return;
    }
    if (result.kind !== 'created') throw new Error('Unexpected create result');
    const ticket = await getSerializedTicket(userId, result.ticketId);
    res.json({ success: true, ticket });
  } catch (error) {
    if (error instanceof TicketImageOwnershipError) {
      res.status(403).json({ error: error.message });
      return;
    }
    handleTicketRouteError(res, error, '创建票据失败');
  }
});

router.get('/:id', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const result = await getTicketDetail(req, userId, routeId(req.params.id));
    if (!result) {
      res.status(404).json({ error: '票据不存在' });
      return;
    }
    res.json({
      success: true,
      ...(result.isPrivate ? { privacy: PRIVACY_NOTICE } : {}),
      ticket: result.ticket,
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'PRIVACY_ACCESS_REQUIRED') {
      res.status(403).json({ error: '请先验证隐私箱密码', code: 'PRIVACY_ACCESS_REQUIRED' });
      return;
    }
    if (error instanceof Error && error.message === 'PRIVATE_CLOUD_STORAGE_DISABLED') {
      res.status(403).json({
        error: '请先开启私密票据云端存储；当前云私密票据为服务端存储，并非端到端加密',
        code: 'PRIVATE_CLOUD_STORAGE_DISABLED',
        e2ee: false,
      });
      return;
    }
    console.error('获取票据详情失败:', error);
    res.status(500).json({ error: '获取票据详情失败' });
  }
});

router.put('/:id', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const result = await updateTicket({ req, userId }, routeId(req.params.id), req.body);
    if (result.kind === 'error') {
      sendMutationError(res, result);
      return;
    }
    if (result.kind !== 'updated') throw new Error('Unexpected update result');
    const ticket = await getSerializedTicket(userId, result.ticketId);
    res.json({ success: true, ticket });
  } catch (error) {
    handleTicketRouteError(res, error, '更新票据失败');
  }
});

router.delete('/:id', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const result = await deleteTicket({ req, userId }, routeId(req.params.id));
    if (result.kind === 'error') {
      sendMutationError(res, result);
      return;
    }
    res.json({ success: true, message: '票据已移入回收站' });
  } catch (error) {
    handleTicketRouteError(res, error, '删除票据失败');
  }
});

router.post('/:id/restore', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const result = await restoreTicket({ req, userId }, routeId(req.params.id));
    if (result.kind === 'error') {
      sendMutationError(res, result);
      return;
    }
    res.json({ success: true, message: '票据已恢复' });
  } catch (error) {
    handleTicketRouteError(res, error, '恢复票据失败');
  }
});

router.delete('/:id/permanent', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const result = await permanentlyDeleteTicket({ req, userId }, routeId(req.params.id));
    if (result.kind === 'error') {
      sendMutationError(res, result);
      return;
    }
    res.json({ success: true, message: '票据已彻底删除' });
  } catch (error) {
    handleTicketRouteError(res, error, '彻底删除票据失败');
  }
});

export default router;
