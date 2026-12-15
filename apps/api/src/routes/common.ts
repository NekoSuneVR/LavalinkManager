import { z } from 'zod';

export const idParams = z.object({ id: z.string().min(1).max(64) });
export const noContent = z.null();
export const perMinute = (max: number) => ({ rateLimit: { max, timeWindow: 60_000 } });
