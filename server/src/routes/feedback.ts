import { Router, type Request, type Response } from 'express';
import { getSupabaseClient } from '../storage/database/supabase-client.js';
import { authMiddleware, getAuthenticatedUserId } from '../middleware/auth.js';
import { sendFeedbackEmail, sendUserConfirmationEmail, isSmtpConfigured } from '../services/email.js';

const router = Router();

// 反馈类型
type FeedbackType = 'bug' | 'suggestion' | 'other';

// 创建反馈
router.post('/', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const { type, content, contact } = req.body;

    if (!content || !content.trim()) {
      return res.status(400).json({ success: false, error: '反馈内容不能为空' });
    }

    const validTypes: FeedbackType[] = ['bug', 'suggestion', 'other'];
    const feedbackType = validTypes.includes(type) ? type : 'suggestion';

    const client = getSupabaseClient();

    // 插入反馈
    const { data, error } = await client
      .from('feedbacks')
      .insert({
        user_id: userId,
        type: feedbackType,
        content: content.trim(),
        contact: contact?.trim() || null,
        status: 'pending',
      })
      .select()
      .single();

    if (error) {
      console.error('创建反馈失败:', error);
      return res.status(500).json({ success: false, error: '提交失败，请稍后重试' });
    }

    console.log(`[Feedback] 新反馈 #${data.id}: [${feedbackType}] ${content.substring(0, 50)}...`);

    // 发送邮件通知管理员（异步执行，不阻塞响应）
    if (isSmtpConfigured()) {
      const emailData = {
        feedbackId: data.id,
        feedbackType,
        content: content.trim(),
        contact: contact?.trim() || null,
        userId,
        createdAt: data.created_at,
      };
      
      // 发送管理员通知邮件
      sendFeedbackEmail(emailData).catch((emailError) => {
        console.error('[Feedback] 发送管理员邮件通知失败:', emailError);
      });
      
      // 如果用户提供了邮箱，发送确认邮件给用户
      if (contact?.trim() && contact.includes('@')) {
        sendUserConfirmationEmail(emailData).catch((emailError) => {
          console.error('[Feedback] 发送用户确认邮件失败:', emailError);
        });
      }
    }

    res.json({ success: true, feedback: data });
  } catch (error) {
    console.error('提交反馈错误:', error);
    res.status(500).json({ success: false, error: '服务器错误' });
  }
});

// 获取用户反馈列表
router.get('/my', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, error: '未授权' });
    }

    const client = getSupabaseClient();

    const { data, error } = await client
      .from('feedbacks')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('获取反馈列表失败:', error);
      return res.status(500).json({ success: false, error: '获取失败' });
    }

    res.json({ success: true, feedbacks: data });
  } catch (error) {
    console.error('获取反馈列表错误:', error);
    res.status(500).json({ success: false, error: '服务器错误' });
  }
});

// 获取反馈详情
router.get('/:id', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const { id } = req.params;

    if (!userId) {
      return res.status(401).json({ success: false, error: '未授权' });
    }

    const client = getSupabaseClient();

    const { data, error } = await client
      .from('feedbacks')
      .select('*')
      .eq('id', id)
      .eq('user_id', userId)
      .single();

    if (error) {
      console.error('获取反馈详情失败:', error);
      return res.status(404).json({ success: false, error: '反馈不存在' });
    }

    res.json({ success: true, feedback: data });
  } catch (error) {
    console.error('获取反馈详情错误:', error);
    res.status(500).json({ success: false, error: '服务器错误' });
  }
});

export default router;
