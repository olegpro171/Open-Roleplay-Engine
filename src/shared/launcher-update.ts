import { z } from 'zod';

export const launcherUpdateSchema = z.object({
  launchId: z.uuid(),
  phase: z.enum(['preparing', 'ready']).nullable(),
}).strict();

export type LauncherUpdate = z.infer<typeof launcherUpdateSchema>;
