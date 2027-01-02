import { rmdirSync, rmSync } from 'node:fs';
import { dirname, sep } from 'node:path';
import { getAuditCachePath } from '../utils/audits';
import { createConfirmer } from '../utils/confirm';
import {
  BREW_FORMULA,
  detectInstall,
  getCachePath,
  type InstallKind,
  realOrSelf,
  scriptInstallPaths,
} from '../utils/update-check';
import { defaultSpawn, type Spawner } from './add';
import { localCopyMessage, reportSpawn } from './update';

const PREFIX = 'skl uninstall';

export interface UninstallDeps {
  version: string;
  install?: () => InstallKind;
  spawn?: Spawner;
  confirm?: (question: string) => Promise<boolean>;
  removeCache?: () => void;
  removeScriptInstall?: () => void;
  cliPath?: string;
}

export const UNINSTALL_HELP = [
  'Remove the global skl (npm, Homebrew or install.sh) and its cache.',
  'Skills stay: skl rm removes skills. Under npx nothing is removed, a local copy exits 1.',
  '',
  'USAGE skl uninstall [-y]',
  '',
  'OPTIONS',
  '',
  '  -y, --yes           Remove without asking',
  '  -h, --help          Show this help and exit',
].join('\n');

function removeCache(): void {
  rmSync(getCachePath(), { force: true });
  rmSync(getAuditCachePath(), { force: true });
  try {
    rmdirSync(dirname(getCachePath()));
  } catch {
    // not empty or already gone
  }
}

function removeScriptInstall(): void {
  const { dir, link } = scriptInstallPaths();
  // the link may already belong to another skl
  if (realOrSelf(link).startsWith(realOrSelf(dir) + sep)) rmSync(link);
  rmSync(dir, { recursive: true });
}

const INSTALL_LABELS = {
  global: 'the global npm install',
  homebrew: 'Homebrew',
  script: '~/.local',
};

export async function runUninstall(argv: string[], deps: UninstallDeps): Promise<number> {
  if (argv.includes('-h') || argv.includes('--help')) {
    console.log(UNINSTALL_HELP);
    return 0;
  }
  const extra = argv.find((a) => a !== '-y' && a !== '--yes');
  if (extra !== undefined) {
    console.error(`${PREFIX}: unexpected argument ${extra}, use skl uninstall -h for usage`);
    return 1;
  }
  const cliPath = deps.cliPath ?? process.argv[1] ?? '';
  const install = (deps.install ?? (() => detectInstall(cliPath)))();
  if (install === 'npx') {
    console.log(`skl ${deps.version} runs through npx: there is no global install to remove`);
    return 0;
  }
  if (install === 'local') {
    console.error(`${PREFIX}: ${localCopyMessage(cliPath)}; remove that copy by hand`);
    return 1;
  }
  if (argv.length === 0) {
    const ok = await (deps.confirm ?? createConfirmer())(
      `Remove skl ${deps.version} from ${INSTALL_LABELS[install]}?`,
    );
    if (!ok) {
      console.log('Aborted');
      return 1;
    }
  }
  console.log(`==> Removing skl ${deps.version}`);
  if (install === 'script') {
    (deps.removeScriptInstall ?? removeScriptInstall)();
  } else {
    const [command, args] =
      install === 'homebrew'
        ? ['brew', ['uninstall', BREW_FORMULA]]
        : ['npm', ['uninstall', '-g', 'skl-x']];
    const r = await (deps.spawn ?? defaultSpawn)(command, args, false);
    const status = reportSpawn(PREFIX, command, args, r);
    if (status !== 0) return status;
  }
  (deps.removeCache ?? removeCache)();
  console.log(`skl ${deps.version} removed.`);
  console.log(
    'A completion script added with skl completion stays in your shell rc file: remove it by hand.',
  );
  return 0;
}
