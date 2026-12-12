import Link from 'next/link';
import { CardDetailView } from '@/components/cards/CardDetailView';
import { Icon } from '@/components/icons';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <div className="scroll-y h-full">
      <div className="mx-auto max-w-[760px] px-5 pb-16 pt-6 sm:px-8 sm:pt-10">
        <Link href="/board" className="mb-6 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-fg"><Icon name="arrowLeft" size={14} />Task board</Link>
        <CardDetailView cardId={id} key={id} />
      </div>
    </div>
  );
}
