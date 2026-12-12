import { ChatView } from '@/components/chat/ChatView';
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ChatView conversationId={id} key={id} />;
}
