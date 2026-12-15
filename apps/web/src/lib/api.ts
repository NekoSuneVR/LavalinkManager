import { errorSchema } from '@lavalink-manager/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId: string | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** The person closed the dialog that asks for their password. Not shown as an error. */
export class CancelledError extends Error {}

type ConfirmIdentity = () => Promise<boolean>;
let confirmIdentity: ConfirmIdentity | null = null;

/** Sets what to do when the API asks to confirm who you are. */
export function setConfirmIdentity(handler: ConfirmIdentity | null): void {
  confirmIdentity = handler;
}

interface Options {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly body?: unknown;
  /** A JAR file to send instead of `body`. */
  readonly file?: File;
  readonly signal?: AbortSignal;
}

async function send(
  path: string,
  { method = 'GET', body, file, signal }: Options,
): Promise<unknown> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      signal: signal ?? null,
      ...(file ? { body: file, headers: { 'content-type': 'application/java-archive' } } : {}),
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    });
    text = await response.text();
  } catch (error) {
    if (signal?.aborted) throw error;
    throw unreachable(0);
  }
  if (response.status === 204) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw unreachable(response.status);
  }
  if (response.ok) return json;
  const parsed = errorSchema.safeParse(json);
  if (!parsed.success) throw unreachable(response.status);
  const { code, message, details, requestId } = parsed.data.error;
  throw new ApiError(response.status, code, message, details, requestId);
}

const unreachable = (status: number) =>
  new ApiError(status, 'unreachable', 'The server is not answering. Check that it is running.');

/** Calls the API. The type is trusted: the API checks its own answers against the same schemas. */
export async function api<T = void>(path: string, options: Options = {}): Promise<T> {
  try {
    return (await send(path, options)) as T;
  } catch (error) {
    const confirm = confirmIdentity;
    if (!(error instanceof ApiError) || error.code !== 'reauthentication_required' || !confirm) {
      throw error;
    }
    if (!(await confirm())) throw new CancelledError();
    return (await send(path, options)) as T;
  }
}

export const messageOf = (error: unknown): string =>
  error instanceof ApiError ? error.message : 'Something went wrong in the dashboard.';

/** Keeps only paths on this site, so that a crafted link cannot send people elsewhere. */
export function safePath(value: string | null): string {
  if (!value?.startsWith('/')) return '/';
  const url = new URL(value, 'http://here.invalid');
  return url.origin === 'http://here.invalid' ? `${url.pathname}${url.search}` : '/';
}
