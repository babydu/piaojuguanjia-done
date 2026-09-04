import express, { type Request, type Response } from "express";
import { getSupabaseClient } from "../storage/database/supabase-client.js";
import { authMiddleware } from "../middleware/auth.js";
import { z } from "zod";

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
    const userId = req.userId;

    const client = getSupabaseClient();

    // 使用原生 SQL 获取标签及票据数量（PostgreSQL 客户端不支持嵌套 count 查询）
    let tags: any[] = [];
    try {
      const result = await client.raw(`
        SELECT t.*, COUNT(DISTINCT tt.ticket_id) as ticket_count
        FROM tags t
        LEFT JOIN ticket_tags tt ON t.id = tt.tag_id
        LEFT JOIN tickets tk ON tt.ticket_id = tk.id AND tk.id NOT IN (SELECT ticket_id FROM recycle_bin WHERE user_id = $1)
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
    const userId = req.userId;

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
    const userId = req.userId;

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
    const userId = req.userId;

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
    const userId = req.userId;

    const { sourceTagId, targetTagId } = req.body;

    if (!sourceTagId || !targetTagId) {
      return res.status(400).json({ error: "请选择要合并的标签" });
    }

    if (sourceTagId === targetTagId) {
      return res.status(400).json({ error: "不能合并同一个标签" });
    }

    const client = getSupabaseClient();

    // 验证源标签和目标标签都属于当前用户
    const { data: sourceTag, error: sourceError } = await client
      .from("tags")
      .select("id, user_id")
      .eq("id", sourceTagId)
      .single();

    const { data: targetTag, error: targetError } = await client
      .from("tags")
      .select("id, user_id")
      .eq("id", targetTagId)
      .single();

    // 验证标签存在
    if (sourceError || !sourceTag) {
      return res.status(404).json({ error: "源标签不存在" });
    }

    if (targetError || !targetTag) {
      return res.status(404).json({ error: "目标标签不存在" });
    }

    // 验证标签归属（关键安全校验）
    if (sourceTag.user_id !== userId) {
      console.error(`[安全警告] 用户 ${userId} 尝试合并不属于他的标签 ${sourceTagId}`);
      return res.status(403).json({ error: "无权操作此标签" });
    }

    if (targetTag.user_id !== userId) {
      console.error(`[安全警告] 用户 ${userId} 尝试合并不属于他的标签 ${targetTagId}`);
      return res.status(403).json({ error: "无权操作此标签" });
    }

    // 获取源标签的所有票据关联
    const { data: sourceTagLinks, error: fetchError } = await client
      .from("ticket_tags")
      .select("ticket_id")
      .eq("tag_id", sourceTagId);

    if (fetchError) {
      console.error("获取标签关联失败:", fetchError);
      return res.status(500).json({ error: "合并失败" });
    }

    // 批量更新票据标签关联
    for (const link of sourceTagLinks || []) {
      // 检查是否已存在目标标签关联
      const { data: existing } = await client
        .from("ticket_tags")
        .select("id")
        .eq("ticket_id", link.ticket_id)
        .eq("tag_id", targetTagId)
        .single();

      if (!existing) {
        // 创建新关联
        await client.from("ticket_tags").insert({
          ticket_id: link.ticket_id,
          tag_id: targetTagId,
        });
      }
    }

    // 删除源标签的所有关联
    await client
      .from("ticket_tags")
      .delete()
      .eq("tag_id", sourceTagId);

    // 删除源标签
    await client
      .from("tags")
      .delete()
      .eq("id", sourceTagId)
      .eq("user_id", userId);

    res.json({
      success: true,
      message: "标签合并成功",
    });
  } catch (error) {
    console.error("合并标签失败:", error);
    res.status(500).json({ error: "合并标签失败" });
  }
});

export default router;
