import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  version: string;
};

// process.execPath is bun when bun runs vitest, as in CI
const NODE = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).stdout.trim();

let home = '';
let served = '';
let link = '';

// A curl that serves the registry from a folder: `curl -fsSL <url> -o <file>`
const CURL = `#!/bin/sh
echo "$2" >> "$SERVED/requests"
case "$2" in
  *.tgz) cp "$SERVED/skl.tgz" "$4" ;;
  *) cp "$SERVED/meta.json" "$4" ;;
esac
`;

// Serves the built package under the given version
function serve(v: string, files = ['dist', 'install.sh']): void {
  const pkg = join(served, 'package');
  rmSync(pkg, { recursive: true, force: true });
  mkdirSync(pkg);
  for (const f of files) cpSync(join(ROOT, f), join(pkg, f), { recursive: true });
  const json = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ ...json, version: v }));
  spawnSync('tar', ['-czf', join(served, 'skl.tgz'), '-C', served, 'package']);
  const sum = createHash('sha512').update(readFileSync(join(served, 'skl.tgz'))).digest('base64');
  const dist = { tarball: 'https://registry.npmjs.org/skl.tgz', integrity: `sha512-${sum}` };
  writeFileSync(join(served, 'meta.json'), JSON.stringify({ version: v, dist }));
}

// Runs a shell command right before the new version takes its place: `node -e <code> <new> <dest>`
function beforeSwap(command: string): void {
  const node = join(served, 'bin', 'node');
  rmSync(node);
  writeFileSync(node, `#!/bin/sh\ncase "$3" in */new) ${command} ;; esac\nexec "${NODE}" "$@"\n`);
  chmodSync(node, 0o755);
}

function sh(command: string, args: string[]) {
  const r = spawnSync(command, args, {
    encoding: 'utf8',
    env: {
      HOME: home,
      SERVED: served,
      PATH: [join(served, 'bin'), '/usr/bin', '/bin'].join(':'),
      SKL_X_NO_UPDATE_CHECK: '1',
    },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const install = (...args: string[]) => sh('sh', [join(ROOT, 'install.sh'), ...args]);

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'skl-home-')));
  served = mkdtempSync(join(tmpdir(), 'skl-served-'));
  link = join(home, '.local', 'bin', 'skl');
  mkdirSync(join(served, 'bin'));
  writeFileSync(join(served, 'bin', 'curl'), CURL);
  chmodSync(join(served, 'bin', 'curl'), 0o755);
  // not the folder of node: a global skl may be there too
  symlinkSync(NODE, join(served, 'bin', 'node'));
  serve(version);
});
afterEach(() => {
  for (const dir of [home, served]) rmSync(dir, { recursive: true, force: true });
});

describe('install.sh', () => {
  it('installs skl, which then removes itself', () => {
    const r = install();
    expect(r.stderr).toBe('');
    expect(r.stdout).toContain(`skl ${version} installed: ${link}`);
    expect(r.stdout).toContain('to PATH');
    expect(readFileSync(join(served, 'requests'), 'utf8')).toBe(
      'https://registry.npmjs.org/skl-x/latest\nhttps://registry.npmjs.org/skl.tgz\n',
    );
    expect(sh(link, ['-v']).stdout).toBe(`${version}\n`);

    expect(sh(link, ['uninstall', '-y']).status).toBe(0);
    expect(existsSync(link)).toBe(false);
    expect(existsSync(join(home, '.local', 'share', 'skl'))).toBe(false);
  });

  it('replaces its own install with the given version', () => {
    install();
    serve('99.0.0');
    // the copy inside the install is what `skl update` runs
    const own = join(home, '.local', 'share', 'skl', 'install.sh');
    expect(sh('sh', [own, '99.0.0']).status).toBe(0);
    expect(readFileSync(join(served, 'requests'), 'utf8')).toContain('/skl-x/99.0.0\n');
    expect(sh(link, ['-v']).stdout).toBe('99.0.0\n');
  });

  it('keeps the installed version when the checksum does not match', () => {
    install();
    serve('99.0.0');
    writeFileSync(join(served, 'skl.tgz'), 'broken');
    const r = install();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('checksum');
    expect(sh(link, ['-v']).stdout).toBe(`${version}\n`);
  });

  it('puts the installed version back when the new one cannot take its place', () => {
    install();
    serve('99.0.0');
    beforeSwap('exit 1');
    const r = install();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('could not replace');
    expect(sh(link, ['-v']).stdout).toBe(`${version}\n`);
  });

  it('leaves the install of another run that finished first as it is', () => {
    install();
    const dest = join(home, '.local', 'share', 'skl');
    beforeSwap('cp -R "$SERVED/package" "$4" && chmod +x "$4/dist/cli.js"');
    serve('99.0.0');
    const r = install();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('could not replace');
    expect(existsSync(join(dest, 'new'))).toBe(false);
    expect(existsSync(join(dest, 'old'))).toBe(false);
    expect(sh(link, ['-v']).stdout).toBe('99.0.0\n');
  });

  it('refuses a version from before install.sh, which cannot update or remove itself', () => {
    serve('0.4.18', ['dist']);
    const r = install('0.4.18');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('0.4.19');
    expect(existsSync(link)).toBe(false);
    expect(existsSync(join(home, '.local', 'share', 'skl'))).toBe(false);
  });

  it('neither replaces nor removes a copy of skl that it did not install', () => {
    const copy = join(home, '.local', 'share', 'skl');
    const cli = join(copy, 'dist', 'cli.js');
    cpSync(join(ROOT, 'dist'), dirname(cli), { recursive: true });
    cpSync(join(ROOT, 'package.json'), join(copy, 'package.json'));
    const r = install();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`${copy} is not from this installer`);

    const removal = sh('node', [cli, 'uninstall', '-y']);
    expect(removal.status).toBe(1);
    expect(removal.stderr).toContain('remove that copy by hand');
    expect(existsSync(cli)).toBe(true);
  });

  it('does not replace an skl from elsewhere', () => {
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync('/opt/other/skl', link);
    const r = install();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('is not from this installer');
    expect(existsSync(join(home, '.local', 'share'))).toBe(false);
  });
});
