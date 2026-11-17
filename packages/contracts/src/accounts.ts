import { z } from 'zod';
import { IdSchema, IsoDateSchema } from './entities';

export const AccountAuthSchema = z.enum(['authenticated', 'unauthenticated', 'unknown']);
export type AccountAuth = z.infer<typeof AccountAuthSchema>;

export const AssistantAccountSchema = z.object({
  id: IdSchema,
  adapterId: z.string().min(1).max(80),
  name: z.string().min(1).max(80),
  homePath: z.string().min(1),
  auth: AccountAuthSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type AssistantAccount = z.infer<typeof AssistantAccountSchema>;
