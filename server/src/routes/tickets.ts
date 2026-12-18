import express from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { uploadLimiter } from '../middleware/rate-limit.js';
import { uploadTicketImage, uploadImageHandler } from '../tickets/image-upload.js';
import queryRoutes from '../tickets/query-routes.js';
import privacyRoutes from '../tickets/privacy-routes.js';
import crudRoutes from '../tickets/crud-routes.js';

const router = express.Router();

// 上传路径必须位于 /:id 之前；鉴权、限流和 multer 顺序与原实现一致。
router.post(
  '/upload-image',
  authMiddleware,
  uploadLimiter,
  uploadTicketImage.single('file'),
  uploadImageHandler,
);

// 查询路由只注册具体 GET 路径，隐私箱仍在详情 /:id 之前匹配。
router.use(queryRoutes);
router.use(privacyRoutes);
router.use(crudRoutes);

export default router;
