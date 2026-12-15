import type { Metadata } from 'next';

import { safePath } from '@/lib/api';

import { Login } from './login';

export const metadata: Metadata = { title: 'Sign in' };

const first = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value) ?? null;

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const query = await searchParams;
  return <Login next={safePath(first(query.next))} error={first(query.error)} />;
}
