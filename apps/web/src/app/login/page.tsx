'use client';
import { useRouter } from 'next/navigation';
import { IdentityChooser } from '@/components/Identity';

/** Kept so old links still work. Normal use never lands here: the app shows the chooser inline. */
export default function LoginPage() {
  const router = useRouter();
  return (
    <IdentityChooser onChosen={() => {
      const next = new URLSearchParams(window.location.search).get('next');
      router.replace(next && next.startsWith('/') && !next.startsWith('//') ? next : '/');
    }} />
  );
}
