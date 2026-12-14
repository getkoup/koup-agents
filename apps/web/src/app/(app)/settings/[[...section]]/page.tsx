import { SettingsView } from '@/components/settings/SettingsView';
export default async function Page({ params, searchParams }: { params: Promise<{ section?: string[] }>; searchParams: Promise<{ target?: string | string[] }> }) {
  const [{ section }, query] = await Promise.all([params, searchParams]);
  const target = typeof query.target === 'string' ? query.target : undefined;
  return <SettingsView section={section?.[0]} target={target} />;
}
