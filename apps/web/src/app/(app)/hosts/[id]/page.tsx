import type { Metadata } from 'next';

import { HostPage } from './host';

export const metadata: Metadata = { title: 'Docker host' };

export default async function Page({ params }: PageProps<'/hosts/[id]'>) {
  const { id } = await params;
  return <HostPage id={id} />;
}
