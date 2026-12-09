// The registry's settings from the environment. HERDR_THREADS_* wins; HERDR_KANBAN_* (the
// names from before the rename) still works, so a launchd agent or a test that sets it keeps running.
export function setting(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return env[`HERDR_THREADS_${name}`] ?? env[`HERDR_KANBAN_${name}`];
}
