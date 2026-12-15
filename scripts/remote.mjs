// Runs a script from scripts/remote on the Docker test server over SSH. See docs/testing.md.
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import console from 'node:console';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { URL } from 'node:url';

const commands = ['check', 'deploy', 'test', 'agent', 'clean'];
const [command, ...flags] = process.argv.slice(2);
const alias = process.env.LM_TEST_SSH ?? 'lavalink-test';

if (!commands.includes(command) || flags.some((flag) => flag !== '--print')) {
  console.error(`Usage: pnpm remote <${commands.join('|')}> [--print]`);
  console.error('--print shows the script without connecting to anything.');
  process.exit(2);
}
// A leading dash would let ssh read the alias as an option.
if (!/^[A-Za-z0-9][\w.-]*$/.test(alias)) {
  console.error('LM_TEST_SSH must be a plain SSH alias from your SSH config.');
  process.exit(2);
}

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
let script = await read(`remote/${command}.sh`);
if (command === 'deploy') {
  const compose = await read('../deploy/test/compose.yml');
  script = `LM_COMPOSE_B64='${Buffer.from(compose).toString('base64')}'\n${script}`;
}
if (command === 'agent') {
  const bundle = await read('../apps/agent/dist/live-test.mjs').catch(() => null);
  if (!bundle) {
    console.error('Run `pnpm build` first.');
    process.exit(2);
  }
  // Lines of a normal length, as a here-document, because arguments have a limit.
  const lines =
    Buffer.from(bundle)
      .toString('base64')
      .match(/.{1,100}/g) ?? [];
  script = script.replace('@LIVE_TEST@', lines.join('\n'));
}

if (flags.includes('--print')) {
  process.stdout.write(script);
} else {
  const ssh = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', alias, 'sh -s'], {
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  ssh.on('error', (error) => {
    console.error(`Could not start ssh: ${error.message}`);
    process.exitCode = 1;
  });
  ssh.on('close', (code) => {
    if (code === 255) console.error(`SSH connection to "${alias}" failed. See docs/testing.md.`);
    process.exitCode = code ?? 1;
  });
  // If ssh exits early the pipe breaks; the close handler reports the failure.
  ssh.stdin.on('error', () => {});
  ssh.stdin.end(script);
}
