'use client';

import type { Permission } from '@lavalink-manager/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AudioLines,
  Boxes,
  Cable,
  ChevronsUpDown,
  EthernetPort,
  Info,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  LogOut,
  type LucideIcon,
  Menu as MenuIcon,
  Monitor,
  Moon,
  Network,
  PanelLeft,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  Tags,
  UserRound,
  Users,
  Vault,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { Dialog } from 'radix-ui';
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';

import { Button } from '@/components/ui/button';
import { Failure } from '@/components/ui/data';
import { Menu, MenuChoice, MenuItem, MenuLabel, MenuSeparator } from '@/components/ui/menu';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useAction } from '@/lib/hooks';
import { queries, useCan, useMe } from '@/lib/queries';

import { Mark } from './brand';
import { ConfirmIdentity } from './confirm-identity';

interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly permission?: Permission;
  /** Having the permission for one host is enough. */
  readonly anyHost?: boolean;
}

const navigation: { title: string | null; items: NavItem[] }[] = [
  { title: null, items: [{ href: '/', label: 'Overview', icon: LayoutDashboard }] },
  {
    title: 'Lavalink',
    items: [
      {
        href: '/instances',
        label: 'Instances',
        icon: AudioLines,
        permission: 'instances.read',
        anyHost: true,
      },
      {
        href: '/versions',
        label: 'Versions',
        icon: Tags,
        permission: 'updates.read',
        anyHost: true,
      },
      {
        href: '/distributions',
        label: 'Builds and platforms',
        icon: Boxes,
        permission: 'updates.read',
        anyHost: true,
      },
    ],
  },
  {
    title: 'Servers',
    items: [
      {
        href: '/hosts',
        label: 'Docker hosts',
        icon: Server,
        permission: 'hosts.read',
        anyHost: true,
      },
      { href: '/agents', label: 'Agents', icon: Cable, permission: 'hosts.read', anyHost: true },
      {
        href: '/ports',
        label: 'Addresses and ports',
        icon: EthernetPort,
        permission: 'hosts.read',
        anyHost: true,
      },
      {
        href: '/networks',
        label: 'Networks',
        icon: Network,
        permission: 'hosts.read',
        anyHost: true,
      },
    ],
  },
  {
    title: 'Activity',
    items: [
      { href: '/jobs', label: 'Jobs', icon: ListChecks, permission: 'jobs.read' },
      { href: '/audit', label: 'Audit log', icon: ScrollText, permission: 'audit.read' },
    ],
  },
  {
    title: 'Access',
    items: [
      { href: '/users', label: 'Users', icon: Users, permission: 'users.read' },
      { href: '/roles', label: 'Roles', icon: ShieldCheck, permission: 'users.read' },
      { href: '/api-keys', label: 'API keys', icon: KeyRound, permission: 'api-keys.manage' },
      { href: '/secrets', label: 'Secrets', icon: Vault, permission: 'secrets.read' },
    ],
  },
  {
    title: 'System',
    items: [
      { href: '/settings', label: 'Settings', icon: Settings, permission: 'system.read' },
      { href: '/about', label: 'About', icon: Info, permission: 'system.read' },
    ],
  },
];

const COLLAPSED_KEY = 'sidebar-collapsed';
const collapsedListeners = new Set<() => void>();
const readCollapsed = () => {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
};
const onCollapsedChange = (listener: () => void) => {
  collapsedListeners.add(listener);
  return () => collapsedListeners.delete(listener);
};

function useCollapsed(): [boolean, () => void] {
  const collapsed = useSyncExternalStore(onCollapsedChange, readCollapsed, () => false);
  const toggle = () => {
    try {
      localStorage.setItem(COLLAPSED_KEY, collapsed ? '0' : '1');
    } catch {
      // Storage can be turned off. The sidebar then stays open.
    }
    for (const listener of collapsedListeners) listener();
  };
  return [collapsed, toggle];
}

function UserMenu({ collapsed }: { readonly collapsed: boolean }) {
  const me = useMe();
  const { theme, setTheme } = useTheme();
  const client = useQueryClient();
  const signOut = useAction(async () => {
    await api('/auth/logout', { method: 'POST' });
    client.clear();
    // A full page load, so that nothing of this session stays in memory.
    location.assign('/login');
  });
  const router = useRouter();
  return (
    <Menu
      side="top"
      align="start"
      trigger={
        <button
          type="button"
          aria-label={`Account menu for ${me.displayName}`}
          className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left hover:bg-raised"
        >
          <span
            aria-hidden
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-soft font-semibold text-accent uppercase"
          >
            {me.displayName.slice(0, 1)}
          </span>
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{me.displayName}</span>
                <span className="block truncate text-xs text-muted">{me.username}</span>
              </span>
              <ChevronsUpDown className="size-4 shrink-0 text-muted" aria-hidden />
            </>
          )}
        </button>
      }
    >
      <MenuItem
        icon={UserRound}
        onSelect={() => {
          router.push('/account');
        }}
      >
        Account
      </MenuItem>
      <MenuSeparator />
      <MenuLabel>Theme</MenuLabel>
      <MenuChoice
        value={theme ?? 'system'}
        onChange={setTheme}
        options={[
          { value: 'light', label: 'Light', icon: Sun },
          { value: 'dark', label: 'Dark', icon: Moon },
          { value: 'system', label: 'Same as device', icon: Monitor },
        ]}
      />
      <MenuSeparator />
      <MenuItem
        icon={LogOut}
        onSelect={() => {
          signOut.mutate();
        }}
      >
        Sign out
      </MenuItem>
    </Menu>
  );
}

function Navigation({
  collapsed = false,
  onNavigate,
}: {
  readonly collapsed?: boolean;
  readonly onNavigate?: () => void;
}) {
  const can = useCan();
  const path = usePathname();
  return (
    <nav aria-label="Main" className="flex-1 overflow-y-auto px-2.5 py-2">
      {navigation.map(({ title, items }) => {
        const visible = items.filter(
          (item) => !item.permission || can(item.permission, item.anyHost ? 'any' : undefined),
        );
        if (visible.length === 0) return null;
        return (
          <div key={title} className="mb-4">
            {title && (
              <p className={cn('px-2.5 pb-1 text-xs text-muted', collapsed && 'sr-only')}>
                {title}
              </p>
            )}
            <ul className="grid gap-0.5">
              {visible.map(({ href, label, icon: Icon }) => {
                const active = href === '/' ? path === '/' : path.startsWith(href);
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      {...(onNavigate ? { onClick: onNavigate } : {})}
                      aria-current={active ? 'page' : undefined}
                      title={collapsed ? label : undefined}
                      className={cn(
                        'flex h-9 items-center gap-3 rounded-lg px-2.5',
                        active
                          ? 'bg-accent-soft font-medium text-accent'
                          : 'text-muted hover:bg-raised hover:text-ink',
                      )}
                    >
                      <Icon className="size-4.5 shrink-0" aria-hidden />
                      <span className={cn('truncate', collapsed && 'sr-only')}>{label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function Sidebar() {
  const [collapsed, toggle] = useCollapsed();
  return (
    <aside
      className={cn(
        'sticky top-0 hidden h-dvh shrink-0 flex-col border-r bg-surface md:flex',
        collapsed ? 'w-16' : 'w-60',
      )}
    >
      <div className={cn('flex items-center gap-2.5 px-4 pt-4 pb-3', collapsed && 'flex-col px-2')}>
        <Mark />
        {!collapsed && <span className="flex-1 truncate font-semibold">Lavalink Manager</span>}
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={toggle}
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'}
        >
          <PanelLeft />
        </Button>
      </div>
      <Navigation collapsed={collapsed} />
      <div className="border-t p-2.5">
        <UserMenu collapsed={collapsed} />
      </div>
    </aside>
  );
}

function MobileBar() {
  const [open, setOpen] = useState(false);
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2.5 border-b bg-surface px-3 md:hidden">
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger asChild>
          <Button variant="ghost" size="icon" aria-label="Open the menu">
            <MenuIcon />
          </Button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/45" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] flex-col border-r bg-surface"
          >
            <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
              <Mark />
              <Dialog.Title className="font-semibold">Lavalink Manager</Dialog.Title>
            </div>
            <Navigation
              onNavigate={() => {
                setOpen(false);
              }}
            />
            <div className="border-t p-2.5">
              <UserMenu collapsed={false} />
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <span className="font-semibold">Lavalink Manager</span>
    </header>
  );
}

const Splash = () => (
  <div role="status" className="grid min-h-dvh place-content-center text-muted">
    <Activity className="size-6 animate-pulse" aria-hidden />
    <span className="sr-only">Loading</span>
  </div>
);

/** Loads the signed-in person, or sends visitors to the sign-in page. */
export function Shell({ children }: { readonly children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const me = useQuery(queries.me);
  const signedOut = me.error instanceof ApiError && me.error.code === 'unauthenticated';

  useEffect(() => {
    if (signedOut) router.replace(`/login?next=${encodeURIComponent(path)}`);
  }, [signedOut, router, path]);

  if (signedOut || me.isPending) return <Splash />;
  if (!me.data) {
    return (
      <main className="grid min-h-dvh place-content-center">
        <Failure error={me.error} onRetry={() => void me.refetch()} />
      </main>
    );
  }
  return (
    <div className="md:flex">
      <a
        href="#content"
        className="sr-only z-50 rounded-lg bg-accent px-4 py-2 text-accent-ink focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to the content
      </a>
      <Sidebar />
      <MobileBar />
      <main id="content" tabIndex={-1} className="min-w-0 flex-1 outline-none">
        <div className="mx-auto grid max-w-6xl grid-cols-1 gap-5 px-4 py-6 md:px-8 md:py-8">
          {children}
        </div>
      </main>
      <ConfirmIdentity />
    </div>
  );
}
