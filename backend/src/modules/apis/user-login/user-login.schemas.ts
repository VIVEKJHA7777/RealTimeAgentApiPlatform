// What the browser may send for an API's user-login settings (Phase 9, task 9.2b).
import { z } from 'zod';
import { env } from '../../../config/env.js';
import { checkIdpUrl, MAX_URL_LENGTH } from '../../../lib/oidc-discovery.js';

const production = env.NODE_ENV === 'production';
// "" or missing = not set (null); otherwise trimmed
const optionalText = (max: number, what: string) =>
  z.string(`${what} must be text`).trim().max(max, `${what}: at most ${max} characters`).nullish().transform((v) => (v ? v : null));
const optionalIdpUrl = (what: string) =>
  z.string(`${what} must be text`).trim().max(MAX_URL_LENGTH).nullish()
    .transform((v) => (v ? v : null))
    .superRefine((v, ctx) => {
      if (v === null) return;
      const c = checkIdpUrl(v, production);
      if (!c.ok) ctx.addIssue({ code: 'custom', message: `${what}: ${c.reason}` });
    });
// a client id / scope: printable, no spaces (they are space-separated lists in OAuth)
const token = (what: string, max = 200) => z.string().trim().min(1, `${what} can't be empty`).max(max, `${what}: at most ${max} characters`).regex(/^[\x21-\x7e]+$/, `${what}: no spaces or special characters`);

export const saveUserLoginSchema = z.object({
  version: z.int('version must be a whole number').min(0), // the version you loaded (0 = never saved)
  enabled: z.boolean().default(false),
  discoveryUrl: optionalIdpUrl('Discovery address'),
  issuer: optionalText(500, 'Issuer'),
  jwksUrl: optionalIdpUrl('Signing keys address'),
  audience: optionalText(200, 'Audience').refine((v) => v === null || /^[\x21-\x7e]+$/.test(v), 'Audience: no spaces'),
  requiredScope: z.union([token('Required scope'), z.literal(''), z.null()]).optional().transform((v) => (v ? v : null)),
  allowedClients: z.array(token('Client id'), 'allowedClients must be a list').max(20, 'At most 20 client ids').default([])
    .transform((list) => [...new Set(list)]),
  userClaim: z.enum(['email', 'sub', 'preferred_username'], 'userClaim must be email, sub or preferred_username').default('email'),
  // login ON: which tokens /v1 needs (either one · both together · only a person's); "either" = as before
  tokenMode: z.enum(['either', 'both', 'user_only'], 'tokenMode must be either, both or user_only').default('either'),
  memberProfileSourceId: z.string().trim().min(1).max(64).nullish().transform((v) => v ?? null),
  memberOffersSourceId: z.string().trim().min(1).max(64).nullish().transform((v) => v ?? null),
}).strict().superRefine((v, ctx) => {
  if (v.enabled && !v.issuer) ctx.addIssue({ code: 'custom', path: ['issuer'], message: 'Switching login on needs the issuer (use Test connection)' });
  if (v.enabled && !v.jwksUrl) ctx.addIssue({ code: 'custom', path: ['jwksUrl'], message: 'Switching login on needs the signing keys address (use Test connection)' });
  if (v.memberProfileSourceId && v.memberProfileSourceId === v.memberOffersSourceId)
    ctx.addIssue({ code: 'custom', path: ['memberOffersSourceId'], message: 'Profile and offers must be two different files' });
});
export type SaveUserLoginInput = z.infer<typeof saveUserLoginSchema>;

export const testConnectionSchema = z.object({
  discoveryUrl: z.string('Enter the discovery address').trim().min(1, 'Enter the discovery address').max(MAX_URL_LENGTH),
  requiredScope: z.string().trim().max(200).nullish(), // only to warn when the provider doesn't list it
}).strict();

// POST …/user-login/try-token (9.7b): a token to check like /v1 would (never stored, never logged)
export const tryTokenSchema = z.object({
  token: z.string('Paste a token').trim().min(1, 'Paste a token').max(8192, 'That is longer than any access token (8192 characters at most)'),
}).strict();
