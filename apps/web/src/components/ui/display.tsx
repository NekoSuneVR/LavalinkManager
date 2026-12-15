'use client';

import {
  Ban,
  Check,
  CircleCheck,
  CircleX,
  Clock,
  Copy,
  LoaderCircle,
  type LucideIcon,
  TriangleAlert,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';

import { cn } from '@/lib/cn';
import { fullTime, relativeTime } from '@/lib/format';
import { useNow } from '@/lib/hooks';

import { Button } from './button';

const tones = {
  good: 'bg-good-soft text-good',
  warn: 'bg-warn-soft text-warn',
  bad: 'bg-bad-soft text-bad',
  active: 'bg-accent-soft text-accent',
  neutral: 'bg-raised text-muted',
};
export type Tone = keyof typeof tones;

/** State is always given as an icon and text too, never by colour alone. */
export function Badge({
  tone = 'neutral',
  icon: Icon,
  spin = false,
  children,
}: {
  readonly tone?: Tone;
  readonly icon?: LucideIcon;
  readonly spin?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap',
        tones[tone],
      )}
    >
      {Icon && <Icon className={cn('size-3.5', spin && 'animate-spin')} aria-hidden />}
      {children}
    </span>
  );
}

export const statusIcons = {
  ok: CircleCheck,
  failed: CircleX,
  waiting: Clock,
  working: LoaderCircle,
  stopped: Ban,
  warning: TriangleAlert,
};

export function Time({ at }: { readonly at: number }) {
  const now = useNow();
  return (
    <time dateTime={new Date(at).toISOString()} title={fullTime(at)} className="whitespace-nowrap">
      {relativeTime(at, now)}
    </time>
  );
}

export function PageHeader({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="grid max-w-2xl gap-1">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="text-muted">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </header>
  );
}

export function Section({
  title,
  description,
  action,
  children,
  flush = false,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
  readonly children: ReactNode;
  /** For tables and lists that bring their own spacing. */
  readonly flush?: boolean;
}) {
  return (
    <section className="overflow-hidden rounded-xl border bg-surface">
      <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4 pb-3">
        <div className="grid max-w-xl gap-0.5">
          <h2 className="font-semibold">{title}</h2>
          {description && <p className="text-muted">{description}</p>}
        </div>
        {action}
      </header>
      <div className={flush ? 'border-t' : 'px-5 pb-5'}>{children}</div>
    </section>
  );
}

export function CopyButton({ value, label }: { readonly value: string; readonly label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      onClick={() => {
        // Browsers offer the clipboard only over https and on localhost.
        const clipboard = navigator.clipboard as Clipboard | undefined;
        if (!clipboard) {
          toast.error('Copying needs an https address. Select the text and copy it yourself.');
          return;
        }
        clipboard.writeText(value).then(
          () => {
            setCopied(true);
            setTimeout(() => {
              setCopied(false);
            }, 2000);
          },
          () => toast.error('The browser did not allow copying. Select the text instead.'),
        );
      }}
    >
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      {copied ? 'Copied' : label}
    </Button>
  );
}

export function Facts({ items }: { readonly items: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="grid gap-x-8 gap-y-2.5 sm:grid-cols-[auto_1fr]">
      {items.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-muted">{name}</dt>
          <dd className="min-w-0 break-words max-sm:mb-1.5">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
