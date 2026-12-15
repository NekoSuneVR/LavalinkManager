import { LoaderCircle } from 'lucide-react';
import { Slot } from 'radix-ui';
import type { ComponentProps } from 'react';

import { cn } from '@/lib/cn';

const variants = {
  primary: 'bg-accent text-accent-ink hover:opacity-90',
  secondary: 'border border-line-strong/60 bg-surface hover:bg-raised',
  ghost: 'text-muted hover:bg-raised hover:text-ink',
  danger: 'bg-bad text-surface hover:opacity-90',
};

interface ButtonProps extends ComponentProps<'button'> {
  readonly variant?: keyof typeof variants;
  readonly size?: 'normal' | 'icon';
  /** Shows a spinner and ignores clicks. */
  readonly pending?: boolean;
  /** Gives the style to the child element instead, such as a link. */
  readonly asChild?: boolean;
}

export function Button({
  variant = 'secondary',
  size = 'normal',
  pending = false,
  asChild = false,
  className,
  children,
  disabled,
  ...props
}: ButtonProps) {
  const style = cn(
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap transition-colors select-none disabled:cursor-not-allowed disabled:opacity-55 [&_svg]:size-4 [&_svg]:shrink-0',
    size === 'icon' ? 'size-9' : 'h-9 px-3.5',
    variants[variant],
    className,
  );
  if (asChild) return <Slot.Root className={style}>{children}</Slot.Root>;
  return (
    <button
      type="button"
      className={style}
      disabled={(disabled ?? false) || pending}
      aria-busy={pending}
      {...props}
    >
      {pending && <LoaderCircle className="animate-spin" aria-hidden />}
      {children}
    </button>
  );
}
