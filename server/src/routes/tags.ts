import express, { type Request, type Response } from "express";
import { getSupabaseClient } from "../storage/database/supabase-client.js";
import { authMiddleware, getAuthenticatedUserId } from "../middleware/auth.js";
import { z } from "zod";
import { getPool } from "../storage/database/postgres-client.js";

const router = express.Router();
const tagNameSchema = z.object({
  name: z.string().trim().min(1, "标签名称不能为空").max(100, "标签名称最长100个字符"),
});

/**
 * 获取标签列表
 * GET /api/v1/tags
 */
router.get("/", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const client = getSupabaseClient();

    // 使用原生 SQL 获取标签及票据数量（PostgreSQL 客户端不支持嵌套 count 查询）
    let tags: any[] = [];
    try {
      const result = await client.raw(`
        SELECT t.*, COUNT(DISTINCT tt.ticket_id) as ticket_count
        FROM tags t
        LEFT JOIN ticket_tags tt ON t.id = tt.tag_id
        LEFT JOIN tickets tk ON tt.ticket_id = tk.id AND tk.user_id = tt.user_id AND tk.id NOT IN (SELECT ticket_id FROM recycle_bin WHERE user_id = $1)
        WHERE t.user_id = $1
        GROUP BY t.id
        ORDER BY t.created_at DESC
      `, [userId]);
      tags = result.rows;
    } catch (error) {
      console.error("获取标签列表失败:", error);
      return res.status(500).json({ error: "获取标签列表失败" });
    }

    const formattedTags = (tags || []).map((tag: any) => ({
      id: tag.id,
      name: tag.name,
      ticketCount: parseInt(tag.ticket_count) || 0,
      createdAt: tag.created_at,
    }));

    res.json({ success: true, tags: formattedTags });
  } catch (error) {
    console.error("获取标签列表失败:", error);
    res.status(500).json({ error: "获取标签列表失败" });
  }
});

/**
 * 创建标签
 * POST /api/v1/tags
 * Body: { name: string }
 */
router.post("/", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const parsed = tagNameSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || "标签名称无效" });
    }
    const { name } = parsed.data;

    const client = getSupabaseClient();

    // 检查是否已存在同名标签
    const { data: existing } = await client
      .from("tags")
      .select("id")
      .eq("user_id", userId)
      .eq("name", name.trim())
      .single();

    if (existing) {
      return res.status(400).json({ error: "标签已存在" });
    }

    const { data: tag, error } = await client
      .from("tags")
      .insert({
        name: name.trim(),
        user_id: userId,
      })
      .select()
      .single();

    if (error) {
      console.error("创建标签失败:", error);
      return res.status(500).json({ error: "创建标签失败" });
    }

    res.json({
      success: true,
      tag: {
        id: tag.id,
        name: tag.name,
        createdAt: tag.created_at,
      },
    });
  } catch (error) {
    console.error("创建标签失败:", error);
    res.status(500).json({ error: "创建标签失败" });
  }
});

/**
 * 更新标签
 * PUT /api/v1/tags/:id
 * Body: { name: string }
 */
router.put("/:id", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const { id } = req.params;
    const parsed = tagNameSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || "标签名称无效" });
    }
    const { name } = parsed.data;

    const client = getSupabaseClient();

    const { data: tag, error } = await client
      .from("tags")
      .update({ name: name.trim() })
      .eq("id", id)
      .eq("user_id", userId)
      .select()
      .single();

    if (error) {
      console.error("更新标签失败:", error);
      return res.status(500).json({ error: "更新标签失败" });
    }

    res.json({
      success: true,
      tag: {
        id: tag.id,
        name: tag.name,
      },
    });
  } catch (error) {
    console.error("更新标签失败:", error);
    res.status(500).json({ error: "更新标签失败" });
  }
});

/**
 * 删除标签
 * DELETE /api/v1/tags/:id
 */
router.delete("/:id", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const { id } = req.params;
    const client = getSupabaseClient();

    const { error } = await client
      .from("tags")
      .delete()
      .eq("id", id)
      .eq("user_id", userId);

    if (error) {
      console.error("删除标签失败:", error);
      return res.status(500).json({ error: "删除标签失败" });
    }

    res.json({ success: true });
  } catch (error) {
    console.error("删除标签失败:", error);
    res.status(500).json({ error: "删除标签失败" });
  }
});

/**
 * 合并标签
 * POST /api/v1/tags/merge
 * Body: { sourceTagId: string, targetTagId: string }
 */
router.post("/merge", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const { sourceTagId, targetTagId } = req.body;

    if (!sourceTagId || !targetTagId) {
      return res.status(400).json({ error: "请选择要合并的标签" });
    }

    if (sourceTagId === targetTagId) {
      return res.status(400).json({ error: "不能合并同一个标签" });
    }

    if (typeof sourceTagId !== "string" || typeof targetTagId !== "string") {
      return res.status(400).json({ error: "标签参数无效" });
    }
    const transaction = await getPool().connect();
    try {
      await transaction.query("BEGIN");
      const { rows: tags } = await transaction.query(
        `SELECT id FROM tags WHERE id = ANY($1::text[]) AND user_id = $2
         ORDER BY id FOR UPDATE`, [[sourceTagId, targetTagId], userId],
      );
      if (tags.length !== 2) {
        await transaction.query("ROLLBACK");
        return res.status(404).json({ error: "标签不存在或无权访问" });
      }
      // 锁住源标签关联，避免与票据更新并发产生部分合并。
      await transaction.query(
        `SELECT tt.ticket_id FROM ticket_tags tt
         JOIN tickets t ON t.id = tt.ticket_id AND t.user_id = tt.user_id
         WHERE tt.tag_id = $1 AND tt.user_id = $2 FOR UPDATE OF tt`,
        [sourceTagId, userId],
      );
      await transaction.query(
        `INSERT INTO ticket_tags (ticket_id, tag_id, user_id)
         SELECT tt.ticket_id, $2::varchar, $3::varchar FROM ticket_tags tt
         JOIN tickets t ON t.id = tt.ticket_id AND t.user_id = tt.user_id
         WHERE tt.tag_id = $1 AND tt.user_id = $3
         ON CONFLICT DO NOTHING`,
        [sourceTagId, targetTagId, userId],
      );
      await transaction.query("DELETE FROM ticket_tags WHERE tag_id = $1 AND user_id = $2", [sourceTagId, userId]);
      await transaction.query("DELETE FROM tags WHERE id = $1 AND user_id = $2", [sourceTagId, userId]);
      await transaction.query("COMMIT");
      res.json({ success: true, message: "标签合并成功" });
    } catch (error) {
      await transaction.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      transaction.release();
    }
  } catch (error) {
    console.error("合并标签失败:", error);
    res.status(500).json({ error: "合并标签失败" });
  }
});

export default router;
