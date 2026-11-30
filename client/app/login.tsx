import { useI18n } from '@/contexts/I18nProvider';
import { Redirect } from 'expo-router';

export default function LegacyLoginRoute() {
  const { t } = useI18n();
  return <Redirect href="/" />;
}
