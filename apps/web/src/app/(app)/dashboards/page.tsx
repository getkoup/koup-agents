import { Suspense } from 'react';
import { Dashboards } from '@/components/dashboards/Dashboards';

export default function DashboardsPage() {
  return <Suspense><Dashboards /></Suspense>;
}
