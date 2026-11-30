import { z } from 'zod';

export const memoryModeSchema = z.enum(['target', 'maximum']);
export type MemoryMode = z.infer<typeof memoryModeSchema>;
export type InputLimitKind = 'target' | 'capacity';

export function usesMaximumCompression(mode: MemoryMode | undefined, summariesEnabled: boolean, hasPreset: boolean) {
  return mode === 'maximum' && summariesEnabled && hasPreset;
}

export type InputLimit = { limit: number; kind: InputLimitKind };

export function memoryInputBudget(target: number, capacity: number, mode?: MemoryMode): InputLimit {
  return mode === 'maximum' || capacity <= target ? { limit: capacity, kind: 'capacity' } : { limit: target, kind: 'target' };
}

/** Requests capture the active mode. An absent mode is the original target policy. */
export function requestInputLimit(budget: {
  memoryMode?: MemoryMode; targetInputTokens: number; contextWindow: number; reservedOutputTokens: number;
}): InputLimit {
  return memoryInputBudget(budget.targetInputTokens, budget.contextWindow - budget.reservedOutputTokens, budget.memoryMode);
}
