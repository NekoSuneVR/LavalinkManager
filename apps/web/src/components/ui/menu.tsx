'use client';

import { Ellipsis, type LucideIcon } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@/lib/cn';

import { Button } from './button';

export function Menu({
  trigger,
  children,
  ...content
}: {
  readonly trigger: ReactNode;
  readonly children: ReactNode;
} & Pick<ComponentProps<typeof DropdownMenu.Content>, 'align' | 'side'>) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-40 min-w-48 rounded-lg border bg-surface p-1 shadow-lg"
          {...content}
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function RowMenu({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <Menu
      trigger={
        <Button variant="ghost" size="icon" aria-label={label}>
          <Ellipsis />
        </Button>
      }
    >
      {children}
    </Menu>
  );
}

const item =
  'flex h-8 cursor-default items-center gap-2.5 rounded-md px-2.5 outline-none select-none data-disabled:opacity-50 data-highlighted:bg-raised [&_svg]:size-4 [&_svg]:shrink-0';

export function MenuItem({
  icon: Icon,
  danger = false,
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenu.Item> & {
  readonly icon: LucideIcon;
  readonly danger?: boolean;
}) {
  return (
    <DropdownMenu.Item className={cn(item, danger && 'text-bad', className)} {...props}>
      <Icon aria-hidden />
      {children}
    </DropdownMenu.Item>
  );
}

export const MenuSeparator = () => <DropdownMenu.Separator className="my-1 h-px bg-line" />;
export const MenuLabel = ({ children }: { readonly children: ReactNode }) => (
  <DropdownMenu.Label className="px-2.5 py-1.5 text-xs text-muted">{children}</DropdownMenu.Label>
);

export function MenuChoice({
  value,
  onChange,
  options,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly { value: string; label: string; icon: LucideIcon }[];
}) {
  return (
    <DropdownMenu.RadioGroup value={value} onValueChange={onChange}>
      {options.map(({ value: option, label, icon: Icon }) => (
        <DropdownMenu.RadioItem
          key={option}
          value={option}
          className={cn(item, 'data-[state=checked]:font-medium data-[state=checked]:text-accent')}
        >
          <Icon aria-hidden />
          {label}
        </DropdownMenu.RadioItem>
      ))}
    </DropdownMenu.RadioGroup>
  );
}
