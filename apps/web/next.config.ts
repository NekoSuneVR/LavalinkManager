import { join } from 'node:path';

import type { NextConfig } from 'next';

// Read while building, not when starting: Next.js stores rewrites in the build output.
const api = process.env.LM_API_URL ?? 'http://127.0.0.1:4000';

const config: NextConfig = {
  // For the container image: a folder with only the files that the server needs.
  ...(process.env.LM_STANDALONE === 'true'
    ? { output: 'standalone', outputFileTracingRoot: join(import.meta.dirname, '../..') }
    : {}),
  // The dashboard has no photos to resize, so it needs no native image library.
  images: { unoptimized: true },
  poweredByHeader: false,
  // AGENT.md in the main folder is the only file with instructions for AI tools.
  agentRules: false,
  reactStrictMode: true,
  // The API has the same origin as the dashboard, so cookies stay SameSite and CORS stays off.
  // This also passes on WebSocket connections. Agents use the same address as the dashboard.
  rewrites: () =>
    Promise.resolve(
      ['api', 'agent'].map((part) => ({
        source: `/${part}/:path*`,
        destination: `${api}/${part}/:path*`,
      })),
    ),
};

export default config;
