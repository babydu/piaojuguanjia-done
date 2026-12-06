/**
 * 反馈渠道配置。
 *
 * SUPPORT_EMAIL：当前反馈收件邮箱。App 只负责用系统邮件客户端打开一封预填好的草稿，
 * 是否发送由用户决定，应用本身不直接上传任何内容。
 *
 * FEEDBACK_WEB_URL：预留的官网反馈页地址。留空时走邮件；配置后改为在浏览器打开网页表单，
 * 并把类型、内容、联系方式作为查询参数带过去（官网上线后把地址填在这里即可切换，不需要改界面）。
 */
export const SUPPORT_EMAIL = 'piaoju@foxzzz.site';

export const FEEDBACK_WEB_URL = '';
