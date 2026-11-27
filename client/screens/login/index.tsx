import { Redirect } from 'expo-router';

/** 兼容旧版 /login 深链接；本地个人版不再提供账号登录。 */
export default function LegacyLoginRoute() {
  return <Redirect href="/" />;
}
