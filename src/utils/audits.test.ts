import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readAudits } from './audits';

const LOCK = {
  tdd: { source: 'acme/skills', sourceType: 'github' },
  renamed: { source: 'acme/skills', sourceType: 'github', skillName: 'debug' },
  local: { source: '../skills', sourceType: 'local' },
  empty: {},
};
const BODY = {
  tdd: { ath: { risk: 'safe' }, socket: { risk: 'critical', alerts: 2 }, snyk: { risk: 'medium' } },
  debug: {},
};
const TDD = { ath: 'safe', socket: 2, snyk: 'medium' };

let tmp = '';
let cachePath = '';
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'skl-audits-'));
  cachePath = join(tmp, 'cache', 'audits.json');
  vi.stubEnv('DISABLE_TELEMETRY', '');
  vi.stubEnv('DO_NOT_TRACK', '');
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// movedStatus: the status of the address that a 301 of the repository points to
function stubFetch(repoStatus = 200, auditStatus = 200, movedStatus = 200) {
  const fetch = vi.fn(async (url: string) => {
    if (url === 'https://github.com/acme/moved') return { status: movedStatus };
    return url.startsWith('https://github.com/')
      ? { status: repoStatus, headers: new Headers({ location: 'https://github.com/acme/moved' }) }
      : { ok: auditStatus === 200, status: auditStatus, json: async () => BODY };
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('readAudits', () => {
  it('asks once per source, by the name in the source, and skips other lock entries', async () => {
    const fetch = stubFetch();
    const audits = await readAudits(LOCK, cachePath);
    expect([...audits.keys()]).toEqual(['tdd', 'renamed']);
    expect(audits.get('tdd')).toEqual(TDD);
    expect(audits.get('renamed')).toEqual({});
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://github.com/acme/skills',
      'https://www.skills.sh/tele/audit?source=acme%2Fskills&skills=tdd%2Cdebug',
    ]);
  });

  it('takes a second run from the cache until it is a day old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fetch = stubFetch();
    await readAudits(LOCK, cachePath);
    expect((await readAudits(LOCK, cachePath)).get('tdd')).toEqual(TDD);
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    await readAudits(LOCK, cachePath);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('asks again when a skill is not in the cache', async () => {
    const fetch = stubFetch();
    await readAudits({ tdd: LOCK.tdd }, cachePath);
    await readAudits(LOCK, cachePath);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('does not name a private repository to skills.sh', async () => {
    const fetch = stubFetch(404);
    expect((await readAudits(LOCK, cachePath)).get('tdd')).toEqual({});
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('lets the new address of a renamed repository decide', async () => {
    const closed = stubFetch(301, 200, 404);
    expect((await readAudits(LOCK, join(tmp, 'closed.json'))).get('tdd')).toEqual({});
    expect(closed.mock.calls.map(([url]) => url)).toEqual([
      'https://github.com/acme/skills',
      'https://github.com/acme/moved',
    ]);
    stubFetch(301);
    expect((await readAudits(LOCK, cachePath)).get('tdd')).toEqual(TDD);
  });

  it.each([
    [429, 200],
    [200, 500],
  ])('is unknown and not cached for github.com %i, skills.sh %i', async (repo, audit) => {
    stubFetch(repo, audit);
    expect((await readAudits(LOCK, cachePath)).get('tdd')).toBe('unknown');
    stubFetch();
    expect((await readAudits(LOCK, cachePath)).get('tdd')).toEqual(TDD);
  });

  it.each(['DISABLE_TELEMETRY', 'DO_NOT_TRACK'])('sends nothing with %s', async (name) => {
    vi.stubEnv(name, '1');
    const fetch = stubFetch();
    expect((await readAudits(LOCK, cachePath)).get('tdd')).toBe('unknown');
    expect(fetch).not.toHaveBeenCalled();
  });
});
