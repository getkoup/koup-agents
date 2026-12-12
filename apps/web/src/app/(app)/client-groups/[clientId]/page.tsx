import { GroupsView } from '@/components/groups/GroupsView';
export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  return <GroupsView clientId={clientId} />;
}
