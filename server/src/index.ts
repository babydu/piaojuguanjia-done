import express from "express";
import cors from "cors";
import { getConfigStatus, validateS3ConfigOrThrow } from "./config/env.js";
import { apiLimiter } from "./middleware/rate-limit.js";

const syncMode = process.env.SYNC_MODE === 'cloud' ? 'cloud' : 'local';

// Express 应用初始化
const app = express();

// 信任代理配置（用于正确获取客户端 IP，配合 express-rate-limit 使用）
// 安全配置：仅信任本地回环地址和私有网络，防止 X-Forwarded-For 头部被伪造
// 参考：https://express-rate-limit.millennially.warning/post/express-trust-proxy
app.set('trust proxy', 'loopback, linklocal, uniquelocal');

// 端口配置：支持 SERVER_PORT（开发环境）和 PORT（云函数部署）
const port = parseInt(process.env.SERVER_PORT || process.env.PORT || "5000", 10);
const host = process.env.HOST || "0.0.0.0";

// 安全 CORS 配置：区分开发和生产环境
const isProduction = process.env.NODE_ENV === 'production';
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim())
  : isProduction
    ? [] // 生产环境必须配置 ALLOWED_ORIGINS
    : ['http://localhost:5000', 'exp://localhost:19000', 'http://localhost:8081']; // 开发环境默认值

app.use(cors({
  origin: (origin, callback) => {
    // 生产环境：必须配置 ALLOWED_ORIGINS 且 origin 必须匹配
    if (isProduction) {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        console.warn(`[CORS] 生产环境拒绝来自 ${origin} 的跨域请求`);
        callback(new Error('不允许的跨域请求'));
      }
    } else {
      // 开发环境：允许所有 origin（方便调试）
      callback(null, true);
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.use(express.json({ limit: '30mb' }));
app.use(express.urlencoded({ limit: '30mb', extended: true }));

// 全局 API 速率限制
app.use('/api/v1/', apiLimiter);

let scheduleCloudCleanup: (() => Promise<void>) | undefined;
if (syncMode === 'cloud') {
  console.log('[Server] 云兼容模式：验证 S3 对象存储配置');
  validateS3ConfigOrThrow();

  const [
    authRoutes,
    ticketsRoutes,
    tagsRoutes,
    collectionsRoutes,
    ocrRoutes,
    uploadRoutes,
    membershipRoutes,
    settingsRoutes,
    backupRoutes,
    feedbackRoutes,
    imageRoutes,
    cleanupModule,
    verificationCode,
  ] = await Promise.all([
    import('./routes/auth.js'),
    import('./routes/tickets.js'),
    import('./routes/tags.js'),
    import('./routes/collections.js'),
    import('./routes/ocr.js'),
    import('./routes/upload.js'),
    import('./routes/membership.js'),
    import('./routes/settings.js'),
    import('./routes/backup.js'),
    import('./routes/feedback.js'),
    import('./routes/image.js'),
    import('./routes/cleanup.js'),
    import('./services/verification-code.js'),
  ]);
  app.use('/api/v1/auth', authRoutes.default);
  app.use('/api/v1/tickets', ticketsRoutes.default);
  app.use('/api/v1/tags', tagsRoutes.default);
  app.use('/api/v1/collections', collectionsRoutes.default);
  app.use('/api/v1/ocr', ocrRoutes.default);
  app.use('/api/v1/upload', uploadRoutes.default);
  app.use('/api/v1/membership', membershipRoutes.default);
  app.use('/api/v1/settings', settingsRoutes.default);
  app.use('/api/v1/backup', backupRoutes.default);
  app.use('/api/v1/feedback', feedbackRoutes.default);
  app.use('/api/v1/image', imageRoutes.default);
  app.use('/api/v1/cleanup', cleanupModule.default);
  scheduleCloudCleanup = cleanupModule.scheduleCleanup;
  verificationCode.startCleanupTimer();
} else {
  console.log('[Server] 本地模式：云同步、项目 OCR 和项目 API 路由均未启用');
}

// 健康检查
app.get('/api/v1/health', (req, res) => {
  console.log('Health check success');
  res.status(200).json({ status: 'ok' });
});

// 配置状态检查（用于调试，不暴露敏感信息）
app.get('/api/v1/config-status', (req, res) => {
  if (isProduction) {
    return res.status(404).json({ error: '接口不存在' });
  }
    const status = syncMode === 'cloud' ? getConfigStatus() : undefined;
    res.status(200).json({
      success: true,
      data: { syncMode, status },
  });
});

// 全局 404 处理器 - 确保所有未匹配的路由返回 JSON 格式错误
app.use((req, res) => {
  res.status(404).json({ error: '接口不存在', path: req.path });
});

// 全局错误处理器 - 确保所有错误返回 JSON 格式
app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error('[Error]', err.message, err.stack);
  res.status(500).json({ error: '服务器内部错误' });
});

app.listen(port, host, () => {
  console.log(`Server listening at http://${host}:${port}/`);
  
  const scheduleNextCleanup = () => {
    if (!scheduleCloudCleanup) return;
    const now = new Date();
    const nextRun = new Date(now);
    nextRun.setHours(3, 0, 0, 0);
    if (nextRun <= now) {
      nextRun.setDate(nextRun.getDate() + 1);
    }

    const timer = setTimeout(async () => {
      try {
        await scheduleCloudCleanup();
      } catch (error) {
        console.error("定时清理任务失败:", error);
      } finally {
        scheduleNextCleanup();
      }
    }, nextRun.getTime() - now.getTime());
    timer.unref();
  };

  scheduleNextCleanup();
});
