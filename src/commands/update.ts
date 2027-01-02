import { dirname, join } from 'node:path';
import { gray } from '../utils/ansi';
import {
  BREW_FORMULA,
  compareVersions,
  detectInstall,
  fetchLatest,
  type InstallKind,
  realOrSelf,
  writeCache,
} from '../utils/update-check';
import { defaultSpawn, type Spawner, type SpawnOutcome } from './add';

const PREFIX = 'skl update';
const NPX_LATEST = 'npx -y --prefer-online skl-x';

export function localCopyMessage(cliPath: string): string {
  return `skl runs from ${dirname(dirname(realOrSelf(cliPath)))}, not from a global install`;
}

// 0 or 1 for the exit code; a failure goes to stderr
export function reportSpawn(
  prefix: string,
  command: string,
  args: string[],
  r: SpawnOutcome,
): number {
  if (r.status === 0) return 0;
  const reason = r.error ? r.error.message : `exit code ${r.status}`;
  console.error(`${prefix}: ${command} ${args.join(' ')} failed (${reason})`);
  return 1;
}

export interface UpdateDeps {
  version: string;
  install?: () => InstallKind;
  latest?: () => Promise<string | undefined>;
  spawn?: Spawner;
  saveLatest?: (latest: string) => void;
  cliPath?: string;
}

export const UPDATE_HELP = [
  'Install the latest skl the way it was installed: npm (npm i -g skl-x@<latest>), Homebrew or install.sh.',
  'Only a global install is updated: under npx or from a local copy nothing is installed (a local copy says so on stderr, exit 0).',
  '',
  'USAGE skl update',
  '       skl up',
  '',
  'OPTIONS',
  '',
  '  -h, --help          Show this help and exit',
].join('\n');

export async function runUpdate(argv: string[], deps: UpdateDeps): Promise<number> {
  if (argv.includes('-h') || argv.includes('--help')) {
    console.log(UPDATE_HELP);
    return 0;
  }
  const extra = argv[0];
  if (extra !== undefined) {
    console.error(`${PREFIX}: unexpected argument ${extra}, use skl update -h for usage`);
    return 1;
  }
  const cliPath = deps.cliPath ?? process.argv[1] ?? '';
  const install = (deps.install ?? (() => detectInstall(cliPath)))();
  if (install === 'local') {
    // exit 0: a script under `set -e` that runs `skl update` first must not stop here
    console.error(`${PREFIX}: ${localCopyMessage(cliPath)}; update that copy by hand`);
    return 0;
  }
  const spawn = deps.spawn ?? defaultSpawn;
  if (install === 'homebrew') {
    const args = ['upgrade', BREW_FORMULA];
    console.log(`Updating skl via \`brew ${args.join(' ')}\`...`);
    return reportSpawn(PREFIX, 'brew', args, await spawn('brew', args, false));
  }
  const latest = await (deps.latest ?? fetchLatest)();
  if (install === 'npx') {
    // without --prefer-online npx may run an older copy from its cache
    console.log(
      gray(
        latest && compareVersions(latest, deps.version) > 0
          ? `skl ${deps.version} runs through npx; the latest is ${latest}: ${NPX_LATEST}`
          : `skl ${deps.version} runs through npx, which takes the latest version: ${NPX_LATEST}`,
      ),
    );
    return 0;
  }
  if (!latest) {
    console.error(`${PREFIX}: could not get the latest version from registry.npmjs.org`);
    return 1;
  }
  const saveLatest =
    deps.saveLatest ?? ((v: string) => writeCache({ checkedAt: Date.now(), latest: v }));
  if (compareVersions(latest, deps.version) <= 0) {
    saveLatest(latest);
    console.log(gray(`skl ${deps.version} is already the latest`));
    return 0;
  }
  const [command, args] =
    install === 'script'
      ? ['sh', [join(dirname(dirname(realOrSelf(cliPath))), 'install.sh'), latest]]
      : ['npm', ['i', '-g', `skl-x@${latest}`]];
  console.log(`Updating skl via \`${command} ${args.join(' ')}\`...`);
  console.log(`==> Updating skl from ${deps.version} to ${latest}`);
  const status = reportSpawn(PREFIX, command, args, await spawn(command, args, false));
  if (status !== 0) return status;
  saveLatest(latest);
  console.log(`skl ${latest} installed successfully.`);
  return 0;
}
