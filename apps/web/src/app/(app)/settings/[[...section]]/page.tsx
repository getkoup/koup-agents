import { SettingsView } from '@/components/settings/SettingsView';
export default async function Page({ params }: { params: Promise<{ section?: string[] }> }) {
  const { section } = await params;
  return <SettingsView section={section?.[0]} />;
}
