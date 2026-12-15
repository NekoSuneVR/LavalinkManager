'use client';

import { reauthenticateSchema } from '@lavalink-manager/shared';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { FormMessage, TextField } from '@/components/ui/fields';
import { api, setConfirmIdentity } from '@/lib/api';
import { useForm } from '@/lib/hooks';
import { useMe } from '@/lib/queries';

/** Asks for the password when the API wants a recent sign-in, then lets the request continue. */
export function ConfirmIdentity() {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const waiting = useRef<((confirmed: boolean) => void)[]>([]);

  const close = (confirmed: boolean) => {
    setOpen(false);
    for (const resolve of waiting.current.splice(0)) resolve(confirmed);
  };
  useEffect(() => {
    const pending = waiting.current;
    setConfirmIdentity(() => {
      setOpen(true);
      return new Promise((resolve) => pending.push(resolve));
    });
    return () => {
      setConfirmIdentity(null);
      for (const resolve of pending.splice(0)) resolve(false);
    };
  }, []);

  const form = useForm(reauthenticateSchema, async (body) => {
    await api('/auth/reauthenticate', { method: 'POST', body });
    close(true);
  });

  return (
    <Dialog
      open={open}
      onClose={() => {
        close(false);
      }}
      title="Confirm it's you"
      description={
        me.hasPassword
          ? 'This change needs a recent sign-in. You will not be asked again for 10 minutes.'
          : 'This change needs a sign-in from the last 10 minutes. Your account has no password, so sign out and sign in again with your provider.'
      }
    >
      {me.hasPassword ? (
        <form
          noValidate
          className="grid gap-4"
          onSubmit={form.submit((data) => ({
            password: data.get('password'),
            ...(me.twoFactorEnabled ? { code: data.get('code') } : {}),
          }))}
        >
          <FormMessage>{form.message}</FormMessage>
          <TextField
            label="Password"
            name="password"
            type="password"
            autoComplete="current-password"
            error={form.errors.password}
          />
          {me.twoFactorEnabled && (
            <TextField
              label="Two-factor code"
              hint="From your authenticator app, or a recovery code"
              name="code"
              autoComplete="one-time-code"
              error={form.errors.code}
            />
          )}
          <DialogActions>
            <Button type="submit" variant="primary" pending={form.pending}>
              Continue
            </Button>
          </DialogActions>
        </form>
      ) : (
        <DialogActions>
          <Button
            onClick={() => {
              close(false);
            }}
          >
            Close
          </Button>
        </DialogActions>
      )}
    </Dialog>
  );
}
