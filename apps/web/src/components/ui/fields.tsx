'use client';

import {
  Checkbox as RadixCheckbox,
  RadioGroup as RadixRadioGroup,
  Select as RadixSelect,
  Switch as RadixSwitch,
} from 'radix-ui';
import { Check, ChevronDown, Minus, TriangleAlert } from 'lucide-react';
import { type ComponentProps, type ReactNode, useId } from 'react';

import { cn } from '@/lib/cn';

const control =
  'h-9 w-full rounded-lg border border-line-strong bg-surface px-3 text-ink placeholder:text-muted/80 aria-invalid:border-bad disabled:opacity-60';

interface FieldProps {
  readonly label: string;
  readonly hint?: ReactNode | undefined;
  readonly error?: string | undefined;
  readonly className?: string;
}

/** A label, a control, and a hint or error that screen readers connect to it. */
function Field({
  id,
  label,
  hint,
  error,
  className,
  children,
}: FieldProps & { readonly id: string; readonly children: ReactNode }) {
  return (
    <div className={cn('grid gap-1.5', className)}>
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children}
      {(error ?? hint) && (
        <p id={`${id}-note`} className={cn('text-[0.8125rem]', error ? 'text-bad' : 'text-muted')}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

const describe = (id: string, { hint, error }: FieldProps) => ({
  id,
  'aria-invalid': error !== undefined,
  'aria-describedby': (error ?? hint) ? `${id}-note` : undefined,
});

export function TextField({
  label,
  hint,
  error,
  className,
  ...input
}: FieldProps & ComponentProps<'input'>) {
  const id = useId();
  const field = { label, hint, error, ...(className ? { className } : {}) };
  return (
    <Field id={id} {...field}>
      <input className={control} {...describe(id, field)} {...input} />
    </Field>
  );
}

export function TextArea({
  label,
  hint,
  error,
  className,
  ...input
}: FieldProps & ComponentProps<'textarea'>) {
  const id = useId();
  const field = { label, hint, error, ...(className ? { className } : {}) };
  return (
    <Field id={id} {...field}>
      <textarea
        rows={3}
        spellCheck={false}
        className={cn(control, 'h-auto resize-y py-2 font-mono text-[0.8125rem]')}
        {...describe(id, field)}
        {...input}
      />
    </Field>
  );
}

interface Option {
  readonly value: string;
  readonly label: string;
}

interface SelectProps {
  readonly options: readonly Option[];
  readonly name?: string;
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
}

export function Select({
  options,
  className,
  id,
  'aria-label': label,
  'aria-invalid': invalid,
  'aria-describedby': describedBy,
  ...props
}: SelectProps &
  Pick<
    ComponentProps<'button'>,
    'className' | 'id' | 'aria-label' | 'aria-invalid' | 'aria-describedby'
  >) {
  return (
    <RadixSelect.Root {...props}>
      <RadixSelect.Trigger
        id={id}
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        className={cn(control, 'flex items-center justify-between gap-2 text-left', className)}
      >
        <span className="truncate">
          <RadixSelect.Value />
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden />
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          position="popper"
          sideOffset={4}
          className="z-60 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden rounded-lg border bg-surface p-1 shadow-lg"
        >
          <RadixSelect.Viewport>
            {options.map((option) => (
              <RadixSelect.Item
                key={option.value}
                value={option.value}
                className="flex h-8 cursor-default items-center justify-between gap-4 rounded-md px-2.5 outline-none select-none data-highlighted:bg-raised"
              >
                <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
                <RadixSelect.ItemIndicator>
                  <Check className="size-4 text-accent" aria-hidden />
                </RadixSelect.ItemIndicator>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}

export function SelectField({
  label,
  hint,
  error,
  className,
  ...select
}: FieldProps & SelectProps) {
  const id = useId();
  const field = { label, hint, error, ...(className ? { className } : {}) };
  return (
    <Field id={id} {...field}>
      <Select {...describe(id, field)} {...select} />
    </Field>
  );
}

/** One of a few answers that need an explanation. */
export function Choices({
  label,
  value,
  onValueChange,
  options,
}: {
  readonly label: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly options: readonly (Option & { readonly description: string })[];
}) {
  const id = useId();
  return (
    <div className="grid gap-2">
      <p id={id} className="font-medium">
        {label}
      </p>
      <RadixRadioGroup.Root
        aria-labelledby={id}
        value={value}
        onValueChange={onValueChange}
        className="grid gap-2"
      >
        {options.map((option, index) => (
          <label
            key={option.value}
            htmlFor={`${id}-${index}`}
            className="flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 has-data-[state=checked]:border-accent has-data-[state=checked]:bg-accent-soft"
          >
            <RadixRadioGroup.Item
              id={`${id}-${index}`}
              value={option.value}
              aria-label={option.label}
              aria-describedby={`${id}-${index}-note`}
              className="mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface data-[state=checked]:border-accent"
            >
              <RadixRadioGroup.Indicator className="size-2.5 rounded-full bg-accent" />
            </RadixRadioGroup.Item>
            <span className="min-w-0">
              <span className="block break-words">{option.label}</span>
              <span id={`${id}-${index}-note`} className="block text-[0.8125rem] text-muted">
                {option.description}
              </span>
            </span>
          </label>
        ))}
      </RadixRadioGroup.Root>
    </div>
  );
}

interface CheckboxProps {
  readonly label: ReactNode;
  readonly description?: ReactNode;
  readonly checked: boolean | 'indeterminate';
  readonly onCheckedChange: (checked: boolean) => void;
  readonly disabled?: boolean;
}

export function Checkbox({
  label,
  description,
  checked,
  onCheckedChange,
  disabled = false,
}: CheckboxProps) {
  const id = useId();
  return (
    <div className={cn('flex items-start gap-2.5', disabled && 'opacity-60')}>
      <RadixCheckbox.Root
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => {
          onCheckedChange(value === true);
        }}
        aria-describedby={description ? `${id}-note` : undefined}
        className="mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded border border-line-strong bg-surface text-accent-ink data-[state=checked]:border-accent data-[state=checked]:bg-accent data-[state=indeterminate]:border-accent data-[state=indeterminate]:bg-accent"
      >
        <RadixCheckbox.Indicator>
          {checked === 'indeterminate' ? (
            <Minus className="size-3.5" strokeWidth={3} aria-hidden />
          ) : (
            <Check className="size-3.5" strokeWidth={3} aria-hidden />
          )}
        </RadixCheckbox.Indicator>
      </RadixCheckbox.Root>
      <div>
        <label htmlFor={id}>{label}</label>
        {description && (
          <p id={`${id}-note`} className="text-[0.8125rem] text-muted">
            {description}
          </p>
        )}
      </div>
    </div>
  );
}

export function SwitchField({
  label,
  hint,
  ...props
}: {
  readonly label: string;
  readonly hint?: string;
  readonly name?: string;
  readonly defaultChecked?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-6">
      <div>
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        {hint && (
          <p id={`${id}-note`} className="text-[0.8125rem] text-muted">
            {hint}
          </p>
        )}
      </div>
      <RadixSwitch.Root
        id={id}
        aria-describedby={hint ? `${id}-note` : undefined}
        className="mt-0.5 h-5.5 w-10 shrink-0 rounded-full bg-line-strong transition-colors data-[state=checked]:bg-accent"
        {...props}
      >
        <RadixSwitch.Thumb className="block size-4.5 translate-x-0.5 rounded-full bg-surface transition-transform data-[state=checked]:translate-x-5" />
      </RadixSwitch.Root>
    </div>
  );
}

export function FormMessage({ children }: { readonly children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="flex gap-2 rounded-lg bg-bad-soft px-3 py-2 text-bad">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      {children}
    </p>
  );
}
