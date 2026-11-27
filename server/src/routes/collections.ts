import express, { type Request, type Response } from "express";
import { getSupabaseClient } from "../storage/database/supabase-client.js";
import { authMiddleware, getAuthenticatedUserId } from "../middleware/auth.js";
import { z } from "zod";
import { getPool } from "../storage/database/postgres-client.js";

const router = express.Router();
const collectionNameSchema = z.object({
  name: z.string().trim().min(1, "合集名称不能为空").max(100, "合集名称最长100个字符"),
});

/**
 * 获取合集列表
 * GET /api/v1/collections
 */
router.get("/", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const client = getSupabaseClient();

    // 注意：postgres-client 不支持 relation 查询语法如 "*, tickets(count)"
    // 因此需要先获取合集列表，再单独查询每个合集的票据数量
    const { data: collections, error } = await client
      .from("collections")
      .select("id, name, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });

    if (error) {
      console.error("获取合集列表失败:", error);
      return res.status(500).json({ error: "获取合集列表失败" });
    }

    // 批量查询票据数量（从 tickets 表按 collection_id 聚合计数，而非不存在的 collection_tickets 中间表）
    const collectionIds = (collections || []).map((col: any) => col.id);
    let ticketCounts: Record<string, number> = {};
    
    if (collectionIds.length > 0) {
      // Bug 5 Fix: 统计票据数量时排除回收站中的票据
      const placeholders = collectionIds.map((_: any, i: number) => `$${i + 1}`).join(', ');
      const result = await client.raw(`
        SELECT collection_id, COUNT(*) as count 
        FROM tickets 
        WHERE collection_id IN (${placeholders}) AND user_id = $${collectionIds.length + 1}
          AND id NOT IN (SELECT ticket_id FROM recycle_bin WHERE user_id = $${collectionIds.length + 1})
        GROUP BY collection_id
      `, [...collectionIds, userId, userId]);
      
      if (result && result.rows) {
        result.rows.forEach((row: any) => {
          ticketCounts[row.collection_id] = parseInt(row.count, 10);
        });
      }
    }

    const formattedCollections = (collections || []).map((col: any) => ({
      id: col.id,
      name: col.name,
      ticketCount: ticketCounts[col.id] || 0,
      createdAt: col.createdAt,
    }));

    res.json({ success: true, collections: formattedCollections });
  } catch (error) {
    console.error("获取合集列表失败:", error);
    res.status(500).json({ error: "获取合集列表失败" });
  }
});

/**
 * 创建合集
 * POST /api/v1/collections
 * Body: { name: string }
 */
router.post("/", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const parsed = collectionNameSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || "合集名称无效" });
    }
    const { name } = parsed.data;

    const client = getSupabaseClient();

    // 检查是否已存在同名合集
    const { data: existing } = await client
      .from("collections")
      .select("id")
      .eq("user_id", userId)
      .eq("name", name.trim())
      .single();

    if (existing) {
      return res.status(400).json({ error: "合集已存在" });
    }

    const { data: collection, error } = await client
      .from("collections")
      .insert({
        name: name.trim(),
        user_id: userId,
      })
      .select()
      .single();

    if (error) {
      console.error("创建合集失败:", error);
      return res.status(500).json({ error: "创建合集失败" });
    }

    res.json({
      success: true,
      collection: {
        id: collection.id,
        name: collection.name,
        createdAt: collection.created_at,
      },
    });
  } catch (error) {
    console.error("创建合集失败:", error);
    res.status(500).json({ error: "创建合集失败" });
  }
});

/**
 * 更新合集
 * PUT /api/v1/collections/:id
 * Body: { name: string }
 */
router.put("/:id", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const { id } = req.params;
    const parsed = collectionNameSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || "合集名称无效" });
    }
    const { name } = parsed.data;

    const client = getSupabaseClient();

    const { data: collection, error } = await client
      .from("collections")
      .update({ name: name.trim() })
      .eq("id", id)
      .eq("user_id", userId)
      .select()
      .single();

    if (error) {
      console.error("更新合集失败:", error);
      return res.status(500).json({ error: "更新合集失败" });
    }
    if (!collection) {
      return res.status(404).json({ error: "合集不存在" });
    }

    res.json({
      success: true,
      collection: {
        id: collection.id,
        name: collection.name,
      },
    });
  } catch (error) {
    console.error("更新合集失败:", error);
    res.status(500).json({ error: "更新合集失败" });
  }
});

/**
 * 删除合集
 * DELETE /api/v1/collections/:id
 */
router.delete("/:id", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const { id } = req.params;
    const transaction = await getPool().connect();
    try {
      await transaction.query("BEGIN");
      const { rowCount } = await transaction.query(
        "SELECT 1 FROM collections WHERE id = $1 AND user_id = $2 FOR UPDATE", [id, userId],
      );
      if (rowCount !== 1) {
        await transaction.query("ROLLBACK");
        return res.status(404).json({ error: "合集不存在" });
      }
      await transaction.query("UPDATE tickets SET collection_id = NULL WHERE collection_id = $1 AND user_id = $2", [id, userId]);
      await transaction.query("DELETE FROM collections WHERE id = $1 AND user_id = $2", [id, userId]);
      await transaction.query("COMMIT");
      res.json({ success: true });
    } catch (error) {
      await transaction.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      transaction.release();
    }
  } catch (error) {
    console.error("删除合集失败:", error);
    res.status(500).json({ error: "删除合集失败" });
  }
});

export default router;
