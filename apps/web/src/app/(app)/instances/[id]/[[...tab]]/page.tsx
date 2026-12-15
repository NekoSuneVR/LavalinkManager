import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { tabOf } from '@/lib/instance-tabs';

import { InstancePage } from './instance';

export const metadata: Metadata = { title: 'Instance' };

export default async function Page({ params }: PageProps<'/instances/[id]/[[...tab]]'>) {
  const { id, tab = [] } = await params;
  const name = tabOf(tab);
  if (!name) notFound();
  return <InstancePage id={id} firstTab={name} />;
}
