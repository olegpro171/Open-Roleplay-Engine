import { z } from 'zod';

export const operatorPermissionKeys = ['edit', 'delete', 'api', 'connections', 'settings', 'network', 'wipe'] as const;
const permissions = z.record(z.enum(operatorPermissionKeys), z.boolean());
export type OperatorPermissions = z.infer<typeof permissions>;
export const standardOperatorPermissions: OperatorPermissions = {
  edit: true, delete: false, api: false, connections: false, settings: false, network: false, wipe: false,
};
const settings = z.strictObject({ enabled: z.boolean(), permissions });
export type OperatorSettings = z.infer<typeof settings>;
export const operatorCommandSchema = z.strictObject({ revision: z.number().int().nonnegative(), settings });
export const operatorHistoryLimit = 100;
export const operatorStatusSchema = operatorCommandSchema.extend({
  setup: z.strictObject({
    url: z.string().startsWith('codex://plugins/ore?marketplacePath='),
    command: z.string(), args: z.array(z.string()), marketplace: z.string(),
  }).nullable(),
  history: z.array(z.strictObject({
    at: z.number().int().nonnegative().max(8_640_000_000_000_000), action: z.string().min(1).max(80),
    outcome: z.enum(['ok', 'accepted', 'denied', 'failed']),
  })).max(operatorHistoryLimit),
});
export type OperatorStatus = z.infer<typeof operatorStatusSchema>;
