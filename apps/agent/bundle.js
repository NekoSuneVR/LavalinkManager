import { build } from 'esbuild';

/** Puts the agent and everything it needs in one file, so that its image holds only Node.js and it. */
await build({
  entryPoints: {
    agent: `${import.meta.dirname}/src/main.ts`,
    // Tests the agent on a real Docker Engine. See docs/testing.md.
    'live-test': `${import.meta.dirname}/live/main.ts`,
  },
  outdir: `${import.meta.dirname}/dist`,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  // Reads the workspace packages from their source, so that they need no build first.
  conditions: ['lm-source'],
  // Some dependencies are CommonJS and call `require` for modules of Node.js.
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  // Optional native helpers of ws. It works without them.
  external: ['bufferutil', 'utf-8-validate'],
  legalComments: 'eof',
  logLevel: 'warning',
});
