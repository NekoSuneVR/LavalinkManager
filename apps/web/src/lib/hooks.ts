'use client';

import { useMutation } from '@tanstack/react-query';
import { type SubmitEvent, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';

import { ApiError, CancelledError, messageOf } from './api';

/** Runs something from a button. Lists refresh by themselves, and errors appear as a toast. */
export function useAction<Input = void>(
  action: (input: Input) => Promise<unknown>,
  success?: string,
) {
  return useMutation({
    mutationFn: action,
    onSuccess: () => success && toast.success(success),
    onError: (error) => {
      if (!(error instanceof CancelledError)) toast.error(messageOf(error));
    },
  });
}

const issueSchema = z.array(z.object({ path: z.string(), message: z.string() }));

/** Checks a form with the same schema as the API, and shows errors next to their fields. */
export function useForm<T extends z.ZodType>(
  schema: T,
  onSubmit: (value: z.output<T>) => Promise<unknown>,
) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const { mutateAsync, isPending } = useMutation({ mutationFn: onSubmit });

  useEffect(() => {
    if (Object.keys(errors).length === 0) return;
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  const show = (issues: readonly { path: string; message: string }[]) => {
    // The first message for each field is the most useful one.
    setErrors(Object.fromEntries(issues.toReversed().map((i) => [i.path, i.message])));
    const fields = form.current?.elements;
    const hidden = issues.find((issue) => !fields?.namedItem(issue.path));
    setMessage(hidden?.message ?? null);
  };

  const submit = (read: (data: FormData) => unknown) => async (event: SubmitEvent) => {
    event.preventDefault();
    // A dialog may be placed inside another form.
    event.stopPropagation();
    if (isPending) return;
    form.current = event.currentTarget as HTMLFormElement;
    setErrors({});
    setMessage(null);
    const parsed = schema.safeParse(read(new FormData(form.current)));
    if (!parsed.success) {
      show(parsed.error.issues.map((i) => ({ path: String(i.path[0] ?? ''), message: i.message })));
      return;
    }
    try {
      await mutateAsync(parsed.data);
    } catch (error) {
      if (error instanceof CancelledError) return;
      const issues =
        error instanceof ApiError && error.code === 'validation_failed'
          ? issueSchema.safeParse(error.details)
          : null;
      if (issues?.success && issues.data.length > 0) show(issues.data);
      else setMessage(messageOf(error));
    }
  };

  return { errors, message, pending: isPending, submit };
}

/** Follows a value after it stayed the same for a moment, so that not each key press counts. */
export function useSettled<T>(value: T, delayMs = 400): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(value);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [value, delayMs]);
  return settled;
}

/** The current time, updated often enough for "2 minutes ago". */
export function useNow(intervalMs = 20_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, intervalMs);
    return () => {
      clearInterval(timer);
    };
  }, [intervalMs]);
  return now;
}
