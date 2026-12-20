import type { StorySnapshot } from '../../../../shared/transcript';

export function generationState(snapshot: StorySnapshot | null) {
  const latest = snapshot?.latestGeneration;
  const active = latest?.status === 'running' ? latest : undefined;
  const preparation = snapshot?.preparation;
  const preparing = preparation?.status === 'running' ? preparation : undefined;
  const guidance = snapshot?.guidance;
  const learning = guidance?.status === 'running';
  const working = Boolean(active || preparing || learning);
  const interruption = preparation?.status === 'interrupted' && preparation.generationId === latest?.id
    ? preparation.errorMessage ?? preparation.error : null;
  const latestError = interruption ?? latest?.errorMessage ?? latest?.error;
  return { latest, active, preparation, preparing, guidance, learning, working, latestError };
}
