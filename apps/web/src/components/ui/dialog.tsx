'use client';

import { X } from 'lucide-react';
import { AlertDialog, Dialog as RadixDialog } from 'radix-ui';
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from 'react';

import { cn } from '@/lib/cn';

import { Button } from './button';

const overlay = 'fixed inset-0 z-50 bg-black/45';
const panel =
  'fixed inset-x-0 bottom-0 z-50 flex max-h-[92dvh] flex-col rounded-t-2xl border bg-surface shadow-xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-[calc(100vw-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl';

interface DialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly description?: ReactNode;
  readonly wide?: boolean;
  /** For content that cannot be shown again. Only the buttons inside can close it. */
  readonly keepOpen?: boolean;
  readonly children: ReactNode;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  wide = false,
  keepOpen = false,
  children,
}: DialogProps) {
  const hold = (event: Event) => {
    if (keepOpen) event.preventDefault();
  };
  return (
    <RadixDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={overlay} />
        <RadixDialog.Content
          className={cn(panel, wide ? 'sm:max-w-2xl' : 'sm:max-w-md')}
          onEscapeKeyDown={hold}
          onInteractOutside={(event) => {
            // Work in a form is easy to lose with a stray click.
            event.preventDefault();
          }}
          {...(description ? {} : { 'aria-describedby': undefined })}
        >
          <header className="flex items-start justify-between gap-4 px-5 pt-5">
            <div className="grid gap-1">
              <RadixDialog.Title className="text-base font-semibold">{title}</RadixDialog.Title>
              {description && (
                <RadixDialog.Description className="text-muted">
                  {description}
                </RadixDialog.Description>
              )}
            </div>
            {!keepOpen && (
              <RadixDialog.Close asChild>
                <Button variant="ghost" size="icon" className="-mt-1.5 -mr-1.5" aria-label="Close">
                  <X />
                </Button>
              </RadixDialog.Close>
            )}
          </header>
          <div className="overflow-y-auto p-5">{children}</div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export function DialogActions({ children }: { readonly children: ReactNode }) {
  return <div className="flex flex-wrap justify-end gap-2 pt-2">{children}</div>;
}

interface Question {
  readonly title: string;
  readonly description: ReactNode;
  readonly action: string;
  readonly danger?: boolean;
}

const ConfirmContext = createContext<(question: Question) => Promise<boolean>>(() =>
  Promise.resolve(false),
);

/** Asks before something that is hard to undo. Resolves to false when cancelled. */
export const useConfirm = () => useContext(ConfirmContext);

export function ConfirmProvider({ children }: { readonly children: ReactNode }) {
  const [question, setQuestion] = useState<Question | null>(null);
  const [open, setOpen] = useState(false);
  const answer = useRef<(value: boolean) => void>(() => undefined);

  const ask = useCallback((next: Question) => {
    setQuestion(next);
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      answer.current = resolve;
    });
  }, []);
  const close = (value: boolean) => {
    answer.current(value);
    setOpen(false);
  };

  return (
    <ConfirmContext value={ask}>
      {children}
      <AlertDialog.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) close(false);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={overlay} />
          <AlertDialog.Content className={cn(panel, 'gap-4 p-5 sm:max-w-md')}>
            <div className="grid gap-1">
              <AlertDialog.Title className="text-base font-semibold">
                {question?.title}
              </AlertDialog.Title>
              <AlertDialog.Description className="text-muted">
                {question?.description}
              </AlertDialog.Description>
            </div>
            <DialogActions>
              <AlertDialog.Cancel asChild>
                <Button>Cancel</Button>
              </AlertDialog.Cancel>
              <Button
                variant={question?.danger ? 'danger' : 'primary'}
                onClick={() => {
                  close(true);
                }}
              >
                {question?.action}
              </Button>
            </DialogActions>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </ConfirmContext>
  );
}
