import type { Metadata } from 'next';

import { UsersPage } from './users';

export const metadata: Metadata = { title: 'Users' };

export default function Page() {
  return <UsersPage />;
}
