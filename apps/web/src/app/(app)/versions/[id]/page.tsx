import type { Metadata } from 'next';

import { VersionPage } from './version';

export const metadata: Metadata = { title: 'Version' };

export default async function Page({ params }: PageProps<'/versions/[id]'>) {
  const { id } = await params;
  return <VersionPage id={id} />;
}
