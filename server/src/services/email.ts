import nodemailer from 'nodemailer';

// 反馈类型映射
const FEEDBACK_TYPE_LABELS: Record<string, string> = {
  'bug': '问题反馈',
  'suggestion': '功能建议',
  'other': '其他',
};

// 运行时获取SMTP配置
function getSmtpConfig() {
  return {
    host: process.env.SMTP_HOST || 'smtp.qiye.aliyun.com',
    port: parseInt(process.env.SMTP_PORT || '465', 10),
    secure: process.env.SMTP_SECURE !== 'false',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    toEmail: process.env.FEEDBACK_TO_EMAIL || '',
  };
}

// 检查SMTP是否配置
export function isSmtpConfigured(): boolean {
  const config = getSmtpConfig();
  return !!(config.user && config.pass && config.toEmail);
}

// 创建邮件传输器
function createTransporter() {
  const config = getSmtpConfig();
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.user,
      pass: config.pass,
    },
  } as nodemailer.TransportOptions);
}

// 反馈邮件接口
interface FeedbackEmailData {
  feedbackId: number;
  feedbackType: string;
  content: string;
  contact?: string | null;
  userId?: string;
  createdAt?: string;
}

/**
 * HTML转义
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * 发送反馈通知邮件
 */
export async function sendFeedbackEmail(data: FeedbackEmailData): Promise<boolean> {
  if (!isSmtpConfigured()) {
    console.warn('[Email] SMTP未配置，跳过发送反馈邮件');
    return false;
  }

  try {
    const transporter = createTransporter();
    const config = getSmtpConfig();
    
    const typeLabel = FEEDBACK_TYPE_LABELS[data.feedbackType] || data.feedbackType;
    const subject = `【票夹管家】新反馈 #${data.feedbackId} - ${typeLabel}`;
    
    // 构建邮件内容
    const htmlContent = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background: #f5f5f5;">
        <div style="background: white; border-radius: 12px; padding: 24px; box-shadow: 0 2px 8px rgba(0,0,0,0.1);">
          <h2 style="margin: 0 0 20px; color: #333; font-size: 18px; border-bottom: 2px solid #4F46E5; padding-bottom: 10px;">
            📬 用户反馈通知
          </h2>
          
          <div style="margin-bottom: 16px;">
            <span style="display: inline-block; background: #4F46E5; color: white; padding: 4px 12px; border-radius: 16px; font-size: 12px;">
              ${typeLabel}
            </span>
            <span style="margin-left: 8px; color: #666; font-size: 12px;">
              反馈ID: #${data.feedbackId}
            </span>
          </div>
          
          <div style="background: #f8f9fa; border-radius: 8px; padding: 16px; margin-bottom: 16px;">
            <h3 style="margin: 0 0 8px; color: #555; font-size: 14px;">反馈内容：</h3>
            <p style="margin: 0; color: #333; font-size: 14px; line-height: 1.6; white-space: pre-wrap;">
              ${escapeHtml(data.content)}
            </p>
          </div>
          
          ${data.contact ? `
          <div style="margin-bottom: 16px;">
            <h3 style="margin: 0 0 8px; color: #555; font-size: 14px;">联系方式：</h3>
            <p style="margin: 0; color: #4F46E5; font-size: 14px;">
              ${escapeHtml(data.contact)}
            </p>
          </div>
          ` : ''}
          
          <div style="border-top: 1px solid #eee; padding-top: 16px; margin-top: 16px;">
            <p style="margin: 0; color: #999; font-size: 12px;">
              用户ID: ${data.userId || '未知'}<br>
              提交时间: ${data.createdAt || new Date().toISOString()}
            </p>
          </div>
        </div>
        
        <div style="text-align: center; margin-top: 16px;">
          <p style="margin: 0; color: #999; font-size: 11px;">
            此邮件由票夹管家系统自动发送，请勿直接回复
          </p>
        </div>
      </div>
    `;

    const info = await transporter.sendMail({
      from: `"票夹管家" <${config.user}>`,
      to: config.toEmail,
      subject,
      html: htmlContent,
    });

    console.log(`[Email] 反馈邮件发送成功: ${info.messageId}`);
    return true;
  } catch (error) {
    console.error('[Email] 发送反馈邮件失败:', error);
    return false;
  }
}

/**
 * 发送用户反馈确认邮件（发送给用户）
 */
export async function sendUserConfirmationEmail(data: FeedbackEmailData): Promise<boolean> {
  // 检查用户是否提供了邮箱
  if (!data.contact || !data.contact.includes('@')) {
    console.log('[Email] 用户未提供邮箱地址，跳过发送确认邮件');
    return false;
  }

  if (!isSmtpConfigured()) {
    console.warn('[Email] SMTP未配置，跳过发送确认邮件');
    return false;
  }

  try {
    const transporter = createTransporter();
    const config = getSmtpConfig();
    
    const typeLabel = FEEDBACK_TYPE_LABELS[data.feedbackType] || data.feedbackType;
    const subject = `【票夹管家】感谢您的反馈，我们已收到`;
    
    // 构建用户确认邮件内容
    const htmlContent = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background: #f5f5f5;">
        <div style="background: white; border-radius: 12px; padding: 24px; box-shadow: 0 2px 8px rgba(0,0,0,0.1);">
          <h2 style="margin: 0 0 20px; color: #333; font-size: 18px; border-bottom: 2px solid #4F46E5; padding-bottom: 10px;">
            🎉 感谢您的反馈
          </h2>
          
          <p style="margin: 0 0 16px; color: #333; font-size: 14px; line-height: 1.6;">
            尊敬的用户，您好！
          </p>
          
          <p style="margin: 0 0 16px; color: #333; font-size: 14px; line-height: 1.6;">
            感谢您对票夹管家的支持与关注。我们已收到您的反馈，将尽快处理并回复您。
          </p>
          
          <div style="background: #f8f9fa; border-radius: 8px; padding: 16px; margin-bottom: 16px; border-left: 4px solid #4F46E5;">
            <h3 style="margin: 0 0 12px; color: #555; font-size: 14px;">📋 您的反馈信息</h3>
            
            <div style="margin-bottom: 8px;">
              <span style="display: inline-block; background: #4F46E5; color: white; padding: 4px 12px; border-radius: 16px; font-size: 12px;">
                ${typeLabel}
              </span>
              <span style="margin-left: 8px; color: #666; font-size: 12px;">
                反馈编号: #${data.feedbackId}
              </span>
            </div>
            
            <div style="margin-top: 12px;">
              <h4 style="margin: 0 0 6px; color: #555; font-size: 13px;">反馈内容：</h4>
              <p style="margin: 0; color: #333; font-size: 13px; line-height: 1.5; white-space: pre-wrap;">
                ${escapeHtml(data.content.length > 200 ? data.content.substring(0, 200) + '...' : data.content)}
              </p>
            </div>
          </div>
          
          <div style="background: #EEF2FF; border-radius: 8px; padding: 16px; margin-bottom: 16px;">
            <h3 style="margin: 0 0 8px; color: #4F46E5; font-size: 14px;">⏰ 处理时效</h3>
            <p style="margin: 0; color: #555; font-size: 13px; line-height: 1.5;">
              我们会在 <strong>1-3个工作日</strong> 内处理您的反馈，如有需要会通过本邮箱联系您。
            </p>
          </div>
          
          <div style="border-top: 1px solid #eee; padding-top: 16px; margin-top: 16px;">
            <p style="margin: 0; color: #999; font-size: 12px;">
              提交时间: ${data.createdAt || new Date().toLocaleString('zh-CN')}
            </p>
          </div>
        </div>
        
        <div style="text-align: center; margin-top: 16px;">
          <p style="margin: 0 0 8px; color: #4F46E5; font-size: 14px; font-weight: 500;">
            票夹管家团队
          </p>
          <p style="margin: 0; color: #999; font-size: 11px;">
            此邮件由系统自动发送，请勿直接回复
          </p>
        </div>
      </div>
    `;

    const info = await transporter.sendMail({
      from: `"票夹管家" <${config.user}>`,
      to: data.contact,
      subject,
      html: htmlContent,
    });

    console.log(`[Email] 用户确认邮件发送成功: ${info.messageId}, 收件人: ${data.contact}`);
    return true;
  } catch (error) {
    console.error('[Email] 发送用户确认邮件失败:', error);
    return false;
  }
}
