export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const badRequest = (code: string, message: string) => new ApiError(400, code, message);
export const unauthenticated = () => new ApiError(401, 'unauthenticated', 'Sign in to continue');
export const forbidden = (message = 'You do not have permission to do this') =>
  new ApiError(403, 'forbidden', message);
export const notFound = (what: string) => new ApiError(404, 'not_found', `${what} was not found`);
export const conflict = (code: string, message: string) => new ApiError(409, code, message);
export const tooManyRequests = () =>
  new ApiError(429, 'too_many_requests', 'Too many attempts. Try again later.');

/** Both databases report a broken unique rule differently. */
export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  return error.code === '23505' || error.code === 'SQLITE_CONSTRAINT_UNIQUE';
}
