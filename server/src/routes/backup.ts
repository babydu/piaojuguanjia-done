import express, { type Request, type Response } from "express";
import { getSupabaseClient } from "../storage/database/supabase-client.js";
import { authMiddleware } from "../middleware/auth.js";

const router = express.Router();

/**
 * 获取备份状态
 * GET /api/v1/backup/status
 */
router.get("/status", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = req.userId;

    const client = getSupabaseClient();

    // 获取用户信息
    const { data: user } = await client
      .from("users")
      .select("preferences, storage_used")
      .eq("id", userId)
      .single();

    // 获取票据数量
    const { count: ticketCount } = await client
      .from("tickets")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId);

    // 获取图片数量（通过关联表查询属于该用户票据的图片）
    // 注意：postgres-client 不支持 relation 语法，使用原生 SQL
    let imageCount = 0;
    try {
      const result = await client.raw(`
        SELECT COUNT(DISTINCT i.id) as count
        FROM images i
        INNER JOIN tickets t ON i.ticket_id = t.id
        WHERE t.user_id = $1
      `, [userId]);
      
      if (result && result.rows && result.rows.length > 0) {
        imageCount = parseInt(result.rows[0].count, 10);
      }
    } catch (err) {
      console.error("获取图片数量失败:", err);
    }

    // 获取最近备份时间（这里简化处理，实际可以增加备份记录表）
    const preferences = user?.preferences as any;
    const lastBackupAt = preferences?.lastBackupAt || null;

    res.json({
      success: true,
      status: {
        enabled: preferences?.cloudBackup || false,
        lastBackupAt,
        totalTickets: ticketCount || 0,
        totalImages: imageCount || 0,
        storageUsed: user?.storageUsed || 0,
      },
    });
  } catch (error) {
    console.error("获取备份状态失败:", error);
    res.status(500).json({ error: "获取备份状态失败" });
  }
});

/**
 * 切换云备份开关
 * POST /api/v1/backup/toggle
 */
router.post("/toggle", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = req.userId;

    const { enabled } = req.body;
    if (typeof enabled !== "boolean") {
      return res.status(400).json({ error: "enabled 必须为布尔值" });
    }
    const client = getSupabaseClient();

    const { data: user } = await client
      .from("users")
      .select("preferences")
      .eq("id", userId)
      .single();

    const currentPrefs = (user?.preferences as any) || {};
    const newPrefs = { ...currentPrefs, cloudBackup: enabled };

    await client
      .from("users")
      .update({ preferences: newPrefs })
      .eq("id", userId);

    res.json({ success: true });
  } catch (error) {
    console.error("切换备份开关失败:", error);
    res.status(500).json({ error: "切换备份开关失败" });
  }
});

/**
 * 执行备份
 * POST /api/v1/backup/execute
 */
router.post("/execute", authMiddleware, async (req: Request, res: Response) => {
  res.status(501).json({
    error: "备份服务尚未配置",
    code: "BACKUP_SERVICE_UNAVAILABLE",
  });
});

/**
 * 恢复数据
 * POST /api/v1/backup/restore
 */
router.post("/restore", authMiddleware, async (req: Request, res: Response) => {
  res.status(501).json({
    error: "备份恢复服务尚未配置",
    code: "BACKUP_RESTORE_UNAVAILABLE",
  });
});

export default router;
