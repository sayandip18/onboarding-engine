// Workflow entry point: the Temporal bundler loads every export from here.
// Phase 0 placeholder, replaced by LifecycleWorkflow in Phase 1.
export async function pingWorkflow(): Promise<string> {
  return 'pong';
}
