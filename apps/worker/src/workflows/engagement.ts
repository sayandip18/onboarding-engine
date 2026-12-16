import { condition, defineQuery, setHandler } from '@temporalio/workflow';
import type { EngagementMonitorInput } from '@onboarding/shared/lifecycle';

/**
 * Stage 6 monitor (DESIGN s4.9), started once per student when they become Active. For now it only marks that
 * monitoring has begun; the daily-log rule, its clock handling and continueAsNew arrive with Phase 6.
 */
export async function EngagementMonitor(input: EngagementMonitorInput): Promise<void> {
  setHandler(defineQuery<EngagementMonitorInput>('getMonitor'), () => input);
  await condition(() => false);
}
