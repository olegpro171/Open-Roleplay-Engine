import { z } from 'zod';

export const memoryModeSchema = z.enum(['target', 'maximum', 'cache']);
export type MemoryMode = z.infer<typeof memoryModeSchema>;
export type InputLimitKind = 'target' | 'capacity';

export function activeMemoryMode(mode: MemoryMode | undefined, summariesEnabled: boolean, hasPreset: boolean): MemoryMode {
  return summariesEnabled && hasPreset && mode ? mode : 'target';
}

export type InputLimit = { limit: number; kind: InputLimitKind };

export function memoryInputBudget(target: number, capacity: number, mode?: MemoryMode, cacheInputLimit?: number): InputLimit {
  if (mode === 'cache') return cacheInputLimit !== undefined && cacheInputLimit < capacity
    ? { limit: cacheInputLimit, kind: 'target' } : { limit: capacity, kind: 'capacity' };
  return mode === 'maximum' || capacity <= target ? { limit: capacity, kind: 'capacity' } : { limit: target, kind: 'target' };
}

/** Requests capture the active mode. An absent mode is the original target policy. */
export function requestInputLimit(budget: {
  memoryMode?: MemoryMode; cacheInputLimit?: number; targetInputTokens: number; contextWindow: number; reservedOutputTokens: number;
}): InputLimit {
  return memoryInputBudget(budget.targetInputTokens, budget.contextWindow - budget.reservedOutputTokens, budget.memoryMode, budget.cacheInputLimit);
}
