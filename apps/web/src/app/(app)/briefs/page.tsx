import { Suspense } from 'react';
import { BriefsView } from '@/components/briefs/BriefsView';

export default function BriefsPage() {
  return <Suspense><BriefsView /></Suspense>;
}
