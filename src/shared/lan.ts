import { z } from 'zod';
import { localizedMessageSchema } from './localization.js';

export const lanSettingsSchema = z.object({
  enabled: z.boolean(),
  automatic: z.boolean(),
  interfaceId: z.string().min(1).max(300).nullable(),
  port: z.number().int().min(1024).max(65535),
}).strict();
export const lanCommandSchema = lanSettingsSchema.extend({ revision: z.number().int().nonnegative() }).strict();
export const certificateCommandSchema = z.strictObject({
  action: z.enum(['create', 'replace', 'delete']), revision: lanCommandSchema.shape.revision,
});
export const lanInterfaceSchema = z.object({
  id: z.string(), name: z.string(), address: z.ipv4(), netmask: z.ipv4(), prefix: z.number().int().min(8).max(30),
}).strict();
export const lanStatusSchema = z.object({
  passwordSet: z.boolean(),
  passwordRevision: z.uuid(),
  firewallHelp: z.enum(['win32', 'linux']).nullable().default(null),
  revision: z.number().int().nonnegative(),
  settings: lanSettingsSchema,
  interfaces: z.array(lanInterfaceSchema),
  runtime: z.discriminatedUnion('state', [
    z.object({ state: z.literal('off') }),
    z.object({
      state: z.literal('listening'),
      interfaceName: z.string(),
      // Retained for existing consumers: prefer the hostname when available.
      url: z.string().url(),
      ipv4Url: z.string().url(),
      subnet: z.cidrv4(),
      hostname: z.discriminatedUnion('state', [
        z.object({ state: z.literal('available'), url: z.string().url() }),
        z.object({ state: z.literal('unavailable'), localized: localizedMessageSchema }),
      ]),
    }),
    z.object({ state: z.literal('unavailable'), message: z.string(), localized: localizedMessageSchema.optional() }),
  ]),
  hasCertificate: z.boolean(),
  fingerprint: z.string().nullable(),
  certificateRequired: z.boolean(),
  canConfigure: z.boolean(),
});
export type LanSettings = z.infer<typeof lanSettingsSchema>;
export type LanInterface = z.infer<typeof lanInterfaceSchema>;
export type LanStatus = z.infer<typeof lanStatusSchema>;
