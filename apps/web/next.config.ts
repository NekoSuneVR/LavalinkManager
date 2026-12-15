import type { NextConfig } from 'next';

// Read while building, not when starting: Next.js stores rewrites in the build output.
const api = process.env.LM_API_URL ?? 'http://127.0.0.1:4000';

const config: NextConfig = {
  poweredByHeader: false,
  // AGENT.md in the main folder is the only file with instructions for AI tools.
  agentRules: false,
  reactStrictMode: true,
  // The API has the same origin as the dashboard, so cookies stay SameSite and CORS stays off.
  // This also passes on the WebSocket connection.
  rewrites: () => Promise.resolve([{ source: '/api/:path*', destination: `${api}/api/:path*` }]),
};

export default config;
