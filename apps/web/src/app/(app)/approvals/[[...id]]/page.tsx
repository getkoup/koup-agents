import { ApprovalsView } from '@/components/approvals/ApprovalsView';
export default async function Page({ params }: { params: Promise<{ id?: string[] }> }) {
  const { id } = await params;
  return <ApprovalsView approvalId={id?.[0]} />;
}
