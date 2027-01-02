import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const AUDIT_URL = 'https://www.skills.sh/tele/audit';
const TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 3000;

// ath: Gen Agent Trust Hub risk, snyk: Snyk risk, socket: number of Socket alerts
export interface SkillAudit {
  ath?: string;
  socket?: number;
  snyk?: string;
}

// unknown: the request failed or is turned off; an empty audit: skills.sh has none for the skill
export type AuditResult = SkillAudit | 'unknown';

type AuditCache = Record<string, { checkedAt: number; skills: Record<string, SkillAudit> }>;

export function getAuditCachePath(): string {
  return join(homedir(), '.cache', 'skl-x', 'audits.json');
}

function readCache(path: string): AuditCache {
  try {
    return (JSON.parse(readFileSync(path, 'utf8')) as AuditCache | null) ?? {};
  } catch {
    return {};
  }
}

function writeCache(path: string, cache: AuditCache): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(cache));
  } catch {
    // best-effort: ignore failures (read-only fs, etc.)
  }
}

// owner/repo and the name in that repo; a renamed install keeps the original in skillName
function githubSkill(name: string, entry: unknown): { source: string; slug: string } | undefined {
  const { source, sourceType, skillName } = (entry ?? {}) as Record<string, unknown>;
  if (sourceType !== 'github' || typeof source !== 'string') return undefined;
  if (!/^[\w.-]+\/[\w.-]+$/.test(source)) return undefined;
  return { source, slug: typeof skillName === 'string' ? skillName : name };
}

function parseAudit(data: unknown): SkillAudit {
  const { ath, socket, snyk } = (data ?? {}) as Record<
    string,
    { risk?: string; alerts?: number } | undefined
  >;
  return { ath: ath?.risk, socket: socket && (socket.alerts ?? 0), snyk: snyk?.risk };
}

async function fetchAudits(source: string, slugs: string[]): Promise<Record<string, SkillAudit>> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const head = (url: string) => fetch(url, { method: 'HEAD', redirect: 'manual', signal });
  // As `npx skills` does, name only public repositories to skills.sh
  let repo = await head(`https://github.com/${source}`);
  // a renamed one: its new address tells whether it is public
  if (repo.status === 301) repo = await head(repo.headers.get('location') ?? '');
  const isPublic = repo.status === 200;
  if (!isPublic && repo.status !== 404) throw new Error(`github.com: ${repo.status}`);

  let found: Record<string, unknown> = {};
  if (isPublic) {
    const query = new URLSearchParams({ source, skills: slugs.join(',') });
    const res = await fetch(`${AUDIT_URL}?${query}`, { signal });
    if (!res.ok) throw new Error(`skills.sh: ${res.status}`);
    found = (await res.json()) as Record<string, unknown>;
  }
  return Object.fromEntries(slugs.map((slug) => [slug, parseAudit(found[slug])]));
}

// Audits of the lock entries that come from GitHub, by installed skill name
export async function readAudits(
  lockSkills: Record<string, unknown>,
  cachePath: string = getAuditCachePath(),
): Promise<Map<string, AuditResult>> {
  const bySource = new Map<string, { name: string; slug: string }[]>();
  for (const [name, entry] of Object.entries(lockSkills)) {
    const skill = githubSkill(name, entry);
    if (!skill) continue;
    bySource.set(skill.source, [...(bySource.get(skill.source) ?? []), { name, slug: skill.slug }]);
  }

  const out = new Map<string, AuditResult>();
  // the same switches turn off the audit requests of `npx skills`
  const disabled = Boolean(process.env.DISABLE_TELEMETRY || process.env.DO_NOT_TRACK);
  const cache = readCache(cachePath);
  const now = Date.now();
  let changed = false;
  await Promise.all(
    [...bySource].map(async ([source, skills]) => {
      const cached = cache[source];
      let audits = cached && now - cached.checkedAt <= TTL_MS ? cached.skills : undefined;
      if (!disabled && !skills.every(({ slug }) => audits?.[slug])) {
        try {
          const fetched = await fetchAudits(
            source,
            skills.map(({ slug }) => slug),
          );
          audits = fetched;
          cache[source] = { checkedAt: now, skills: fetched };
          changed = true;
        } catch {
          // offline, a timeout or an error status: what is not cached stays unknown
        }
      }
      for (const { name, slug } of skills) out.set(name, audits?.[slug] ?? 'unknown');
    }),
  );
  if (changed) writeCache(cachePath, cache);
  return out;
}
