import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setColorEnabled } from '../utils/ansi';
import type { SpawnOutcome } from './add';
import { runUpdate, UPDATE_HELP } from './update';

let out: string[] = [];
let err: string[] = [];

beforeEach(() => {
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((s: string) => {
    out.push(s);
  });
  vi.spyOn(console, 'error').mockImplementation((s: string) => {
    err.push(s);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  setColorEnabled(false);
});

function deps(over: Partial<Parameters<typeof runUpdate>[1]> = {}) {
  const calls: { command: string; args: string[] }[] = [];
  const saved: string[] = [];
  const spawn = (command: string, args: string[]): SpawnOutcome => {
    calls.push({ command, args });
    return { status: 0 };
  };
  return {
    calls,
    saved,
    deps: {
      version: '0.4.10',
      install: () => 'global' as const,
      latest: async () => '0.4.11',
      spawn,
      saveLatest: (v: string) => saved.push(v),
      cliPath: '/opt/lib/node_modules/skl-x/dist/cli.js',
      ...over,
    },
  };
}

describe('runUpdate', () => {
  it('installs the latest version globally with npm and caches it', async () => {
    const d = deps();
    expect(await runUpdate([], d.deps)).toBe(0);
    expect(d.calls).toEqual([{ command: 'npm', args: ['i', '-g', 'skl-x@0.4.11'] }]);
    expect(out).toEqual([
      'Updating skl via `npm i -g skl-x@0.4.11`...',
      '==> Updating skl from 0.4.10 to 0.4.11',
      'skl 0.4.11 installed successfully.',
    ]);
    expect(d.saved).toEqual(['0.4.11']);
  });

  it('updates an install.sh copy with its own install.sh', async () => {
    const d = deps({
      install: () => 'script',
      cliPath: '/home/u/.local/share/skl/dist/cli.js',
    });
    expect(await runUpdate([], d.deps)).toBe(0);
    expect(d.calls).toEqual([
      { command: 'sh', args: ['/home/u/.local/share/skl/install.sh', '0.4.11'] },
    ]);
    expect(d.saved).toEqual(['0.4.11']);
  });

  it('leaves a Homebrew copy to brew, without asking the npm registry', async () => {
    const latest = vi.fn(async () => '0.4.11');
    const d = deps({ install: () => 'homebrew', latest });
    expect(await runUpdate([], d.deps)).toBe(0);
    expect(d.calls).toEqual([{ command: 'brew', args: ['upgrade', 'ihororlovskyi/tap/skl'] }]);
    expect(latest).not.toHaveBeenCalled();
  });

  it('installs nothing when the version is already the latest', async () => {
    const d = deps({ latest: async () => '0.4.10' });
    expect(await runUpdate([], d.deps)).toBe(0);
    expect(d.calls).toEqual([]);
    expect(out).toEqual(['skl 0.4.10 is already the latest']);
    expect(d.saved).toEqual(['0.4.10']);
  });

  it('exits 1 when the registry gives no version', async () => {
    const d = deps({ latest: async () => undefined });
    expect(await runUpdate([], d.deps)).toBe(1);
    expect(d.calls).toEqual([]);
    expect(err.join('\n')).toContain('could not get the latest version from registry.npmjs.org');
  });

  it('exits 1 when npm fails and keeps the cache as it was', async () => {
    const d = deps({ spawn: () => ({ status: 243 }) });
    expect(await runUpdate([], d.deps)).toBe(1);
    expect(err.join('\n')).toContain('npm i -g skl-x@0.4.11 failed (exit code 243)');
    expect(out).not.toContain('skl 0.4.11 installed successfully.');
    expect(d.saved).toEqual([]);
  });

  it('prints the already-the-latest line in gray with color, plain without', async () => {
    setColorEnabled(true);
    await runUpdate([], deps({ latest: async () => '0.4.10' }).deps);
    expect(out).toEqual(['\x1b[90mskl 0.4.10 is already the latest\x1b[0m']);
  });

  it('prints the npx lines in gray with color', async () => {
    setColorEnabled(true);
    await runUpdate([], deps({ install: () => 'npx' }).deps);
    await runUpdate([], deps({ install: () => 'npx', latest: async () => '0.4.10' }).deps);
    expect(out).toEqual([
      '\x1b[90mskl 0.4.10 runs through npx; the latest is 0.4.11: npx -y --prefer-online skl-x\x1b[0m',
      '\x1b[90mskl 0.4.10 runs through npx, which takes the latest version: npx -y --prefer-online skl-x\x1b[0m',
    ]);
  });

  it('keeps the real update lines uncolored', async () => {
    setColorEnabled(true);
    await runUpdate([], deps().deps);
    expect(out).toEqual([
      'Updating skl via `npm i -g skl-x@0.4.11`...',
      '==> Updating skl from 0.4.10 to 0.4.11',
      'skl 0.4.11 installed successfully.',
    ]);
  });

  it('under npx installs nothing and names the running version', async () => {
    const d = deps({ install: () => 'npx', version: '0.4.11' });
    expect(await runUpdate([], d.deps)).toBe(0);
    expect(out).toEqual([
      'skl 0.4.11 runs through npx, which takes the latest version: npx -y --prefer-online skl-x',
    ]);
    expect(d.calls).toEqual([]);
    expect(d.saved).toEqual([]);
  });

  it('under npx with an older cached copy names both versions', async () => {
    const d = deps({ install: () => 'npx' });
    expect(await runUpdate([], d.deps)).toBe(0);
    expect(out).toEqual([
      'skl 0.4.10 runs through npx; the latest is 0.4.11: npx -y --prefer-online skl-x',
    ]);
    expect(d.calls).toEqual([]);
  });

  it('under npx without the registry names the running version only', async () => {
    const d = deps({ install: () => 'npx', latest: async () => undefined });
    expect(await runUpdate([], d.deps)).toBe(0);
    expect(out).toEqual([
      'skl 0.4.10 runs through npx, which takes the latest version: npx -y --prefer-online skl-x',
    ]);
  });

  it('from a local copy exits 0, names its folder and asks no registry', async () => {
    const latest = vi.fn(async () => '0.4.11');
    const d = deps({ install: () => 'local', latest, cliPath: '/work/skl-x/dist/cli.js' });
    expect(await runUpdate([], d.deps)).toBe(0);
    expect(out).toEqual([]);
    expect(err.join('\n')).toContain('skl runs from /work/skl-x, not from a global install');
    expect(latest).not.toHaveBeenCalled();
    expect(d.calls).toEqual([]);
  });

  it('prints help for -h and refuses arguments', async () => {
    const d = deps();
    expect(await runUpdate(['-h'], d.deps)).toBe(0);
    expect(out).toEqual([UPDATE_HELP]);
    expect(await runUpdate(['0.4.6'], d.deps)).toBe(1);
    expect(err.join('\n')).toContain('unexpected argument 0.4.6');
    expect(d.calls).toEqual([]);
  });
});
