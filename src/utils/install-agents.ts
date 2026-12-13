// npx skills uses the same universal root for Codex, OpenCode and Pi in both scopes.
export const AGENT_DIRS = {
  codex: '.agents/skills',
  'claude-code': '.claude/skills',
  opencode: '.agents/skills',
  pi: '.agents/skills',
} as const;

export type Agent = keyof typeof AGENT_DIRS;
export const INSTALL_AGENTS = Object.keys(AGENT_DIRS) as Agent[];

export function isAgent(value: string): value is Agent {
  return Object.hasOwn(AGENT_DIRS, value);
}
