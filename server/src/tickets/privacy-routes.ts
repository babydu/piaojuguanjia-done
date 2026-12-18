import express, { type Request, type Response } from 'express';
import { authMiddleware, getAuthenticatedUserId } from '../middleware/auth.js';
import { requirePrivacyAccess } from '../services/privacy-access.js';
import { listPrivacyBoxTickets } from './query-service.js';
import { PRIVACY_NOTICE } from './http.js';

const router = express.Router();

router.get('/privacy-box', authMiddleware, requirePrivacyAccess, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const tickets = await listPrivacyBoxTickets(req, userId, req.query.sort ?? 'newest');
    res.json({ success: true, tickets, privacy: PRIVACY_NOTICE });
  } catch (error) {
    if (error instanceof Error && error.message === 'PRIVATE_CLOUD_STORAGE_DISABLED') {
      res.status(403).json({
        error: '请先开启私密票据云端存储；当前云私密票据为服务端存储，并非端到端加密',
        code: 'PRIVATE_CLOUD_STORAGE_DISABLED',
        e2ee: false,
      });
      return;
    }
    console.error('获取私密票据列表失败:', error);
    res.status(500).json({ error: '获取私密票据列表失败' });
  }
});

export default router;
