// An API's user-login settings (Phase 9, task 9.2b): read, save (version-checked), Test connection.
// Storage only: /v1 starts using them in task 9.3. No row = login off = /v1 exactly as before.
import { env } from '../../../config/env.js';
import type { Api, ApiUserLogin } from '../../../generated/prisma/client.js';
import { AppError } from '../../../lib/app-error.js';
import { logger } from '../../../lib/logger.js';
import { testConnection as runTestConnection } from '../../../lib/oidc-discovery.js';
import { prisma } from '../../../lib/prisma.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { isUniqueViolation } from '../../../lib/prisma-errors.js';
import { checkUserToken, JWT_SHAPE } from '../../../lib/user-token.js';
import { KEY_SEP, personKey } from '../../data-sources/source-rules.js';
import { createRateLimiter } from '../../../lib/rate-limit.js';
import type { SaveUserLoginInput } from './user-login.schemas.js';
import type { StoredDesign } from '../design/design.schemas.js';
import { KIND_LABEL, type MemberFiles, memberColumnsBroken } from '../design/member-sources.js';

// What the browser may see (no row → the defaults, version 0).
export function toPublicUserLogin(row: ApiUserLogin | null) {
  return {
    enabled: row?.enabled ?? false,
    discoveryUrl: row?.discoveryUrl ?? null,
    issuer: row?.issuer ?? null,
    jwksUrl: row?.jwksUrl ?? null,
    audience: row?.audience ?? null,
    requiredScope: row?.requiredScope ?? null,
    allowedClients: row?.allowedClients ?? [],
    userClaim: row?.userClaim ?? 'email',
    tokenMode: row?.tokenMode ?? 'either',
    memberProfileSourceId: row?.memberProfileSourceId ?? null,
    memberOffersSourceId: row?.memberOffersSourceId ?? null,
    version: row?.version ?? 0, // send this back when saving
    updatedAt: row?.updatedAt ?? null,
  };
}

// The brand's member files (to choose from); public sources are not offered.
async function memberSources(organizationId: string) {
  const list = await prisma.dataSource.findMany({
    where: { organizationId, role: { in: ['member_profile', 'member_offers'] } },
    select: { id: true, name: true, role: true, idColumn: true, productColumn: true, columns: true, rowCount: true, activeGeneration: true },
    orderBy: { createdAt: 'asc' },
  });
  return list.map(({ activeGeneration, columns, ...s }) => ({ ...s, columns: columns as string[], hasData: activeGeneration !== null })); // columns: for the Design's Personal value picker (9.4d)
}

// GET …/apis/:apiSlug/user-login
export async function getUserLogin(api: Api) {
  const row = await prisma.apiUserLogin.findUnique({ where: { apiId: api.id } });
  return { userLogin: toPublicUserLogin(row), memberSources: await memberSources(api.organizationId) };
}

// PUT …/apis/:apiSlug/user-login: the whole settings; refused if someone saved after you loaded (409).
export async function saveUserLogin(api: Api, input: SaveUserLoginInput, by: string) {
  // the member files: this brand's, and of the right kind (the database also checks the brand)
  const wanted = [
    { id: input.memberProfileSourceId, role: 'member_profile', field: 'memberProfileSourceId', label: 'member profile' },
    { id: input.memberOffersSourceId, role: 'member_offers', field: 'memberOffersSourceId', label: 'member offers' },
  ].filter((w): w is typeof w & { id: string } => !!w.id);
  if (wanted.length) {
    const found = await prisma.dataSource.findMany({ where: { organizationId: api.organizationId, id: { in: wanted.map((w) => w.id) } }, select: { id: true, role: true, name: true } });
    const details = wanted.flatMap((w) => {
      const f = found.find((x) => x.id === w.id);
      if (!f) return [{ field: w.field, message: `No such data source in this brand` }];
      if (f.role !== w.role) return [{ field: w.field, message: `"${f.name}" is not a ${w.label} file` }];
      return [];
    });
    if (details.length) throw new AppError(400, 'USER_LOGIN_INVALID', 'Some settings are invalid', { details });
  }
  const data = {
    enabled: input.enabled, discoveryUrl: input.discoveryUrl, issuer: input.issuer, jwksUrl: input.jwksUrl, audience: input.audience,
    requiredScope: input.requiredScope, allowedClients: input.allowedClients, userClaim: input.userClaim, tokenMode: input.tokenMode,
    memberProfileSourceId: input.memberProfileSourceId, memberOffersSourceId: input.memberOffersSourceId,
  };
  const changed = () => new AppError(409, 'USER_LOGIN_CHANGED', 'Someone saved these login settings after you opened them. Reload to see the latest.');
  try {
    const row = await prisma.$transaction(async (tx) => {
      // Lock order as in design saves: the API row first (FOR UPDATE: a design save waits for us, and we for it),
      // then the login row, then the chosen member files (FOR SHARE: a new version can't switch in meanwhile).
      const [apiRow] = await tx.$queryRaw<{ design: StoredDesign | null }[]>`SELECT design FROM apis WHERE id = ${api.id} FOR UPDATE`;
      const [locked] = await tx.$queryRaw<{ version: number }[]>`SELECT version FROM api_user_login WHERE api_id = ${api.id} FOR UPDATE`;
      const current = locked?.version ?? 0;
      if (input.version !== current) {
        throw new AppError(409, 'USER_LOGIN_CHANGED', 'Someone saved these login settings after you opened them. Reload to see the latest.', {
          details: [{ field: 'version', message: `The latest version is ${current}` }],
        });
      }
      // 9.2c: the design's member value sources must keep their columns in the files chosen now
      const ids = [input.memberProfileSourceId, input.memberOffersSourceId].filter((x): x is string => !!x);
      const rows = ids.length ? await tx.$queryRaw<{ id: string; name: string; columns: string[] }[]>`
        SELECT id, name, columns FROM data_sources WHERE id = ANY(${ids}) FOR SHARE` : [];
      const file = (id: string | null) => rows.find((r) => r.id === id) ?? null;
      const files: MemberFiles = { profile: file(input.memberProfileSourceId), offers: file(input.memberOffersSourceId) };
      const broken = memberColumnsBroken(apiRow?.design ?? null, files);
      if (broken.length) {
        throw new AppError(409, 'USER_LOGIN_IN_USE', "The API's design reads member columns these settings would take away. Change the design first.", {
          details: broken.map((b) => ({
            field: b.kind === 'profile' ? 'memberProfileSourceId' : 'memberOffersSourceId',
            message: b.file
              ? `The ${KIND_LABEL[b.kind]} file "${b.file}" has no ${b.missing.map((c) => `"${c}"`).join(', ')}`
              : `The design reads ${b.missing.map((c) => `"${c}"`).join(', ')} from the ${KIND_LABEL[b.kind]} file`,
          })),
        });
      }
      return locked
        ? tx.apiUserLogin.update({ where: { apiId: api.id }, data: { ...data, version: current + 1 } })
        // two first saves at once: both see no row; the second insert hits the key → 409 below
        : tx.apiUserLogin.create({ data: { apiId: api.id, organizationId: api.organizationId, ...data, version: 1 } });
    });
    logger.info({ apiId: api.id, enabled: row.enabled, version: row.version, by }, 'user-login settings saved');
    return { userLogin: toPublicUserLogin(row), memberSources: await memberSources(api.organizationId) };
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (isUniqueViolation(err)) throw changed();
    // a member file deleted between the check above and the commit (the brand key is checked at commit)
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') {
      throw new AppError(400, 'USER_LOGIN_INVALID', 'A chosen member file no longer exists. Reload and choose again.', { cause: err });
    }
    throw err;
  }
}

// POST …/apis/:apiSlug/user-login/test-connection: fetch the discovery + keys (nothing saved).
// Limited per user: the server fetches an address the user typed.
const testLimiter = createRateLimiter(20, 60_000);
export async function testConnection(userId: string, discoveryUrl: string, requiredScope: string | null | undefined) {
  const wait = testLimiter.hit(userId);
  if (wait) throw new AppError(429, 'TOO_MANY_CONNECTION_TESTS', `Too many connection tests. Try again in ${wait} s.`);
  return runTestConnection(discoveryUrl, { production: env.NODE_ENV === 'production', requiredScope: requiredScope ?? null });
}

// POST …/apis/:apiSlug/user-login/try-token (9.7b): check a pasted access token with the SAVED settings, exactly as
// /v1 does (lib/user-token.ts), and say who it is and what the member files have for them. Nothing is stored; the
// token is never logged or sent back. Limited per user (a bad token can make the server refetch the keys).
const tryLimiter = createRateLimiter(30, 60_000);
export async function tryToken(api: Api, userId: string, token: string) {
  const wait = tryLimiter.hit(userId);
  if (wait) throw new AppError(429, 'TOO_MANY_TOKEN_TRIES', `Too many tries. Try again in ${wait} s.`);
  const row = await prisma.apiUserLogin.findUnique({ where: { apiId: api.id } });
  if (!row?.issuer || !row.jwksUrl) {
    throw new AppError(409, 'USER_LOGIN_NOT_SET', 'Set the identity provider first: Test connection, then Save.');
  }
  const loginEnabled = row.enabled;
  if (!JWT_SHAPE.test(token)) {
    return {
      ok: false, status: 401, code: 'UNAUTHORIZED', loginEnabled, user: null, expiresAt: null, check: null, members: null,
      message: token.startsWith('rtk_')
        ? "That's a service token (rtk_…). Paste a signed-in person's access token (it starts with eyJ)."
        : "That isn't an access token: it should look like eyJ….eyJ….… (three parts with dots).",
    };
  }
  const r = await checkUserToken(token, {
    issuer: row.issuer, jwksUrl: row.jwksUrl, audience: row.audience, requiredScope: row.requiredScope,
    allowedClients: row.allowedClients, userClaim: row.userClaim,
  }, { production: env.NODE_ENV === 'production' });
  const { kid, alg, typ, iss, azp, aud, scope, sub, exp } = r.check; // what the call log keeps too: no token, no signature
  const check = { kid, alg, typ, iss, azp, aud, scope, sub };
  const expiresAt = typeof exp === 'number' ? new Date(exp * 1000).toISOString() : null;
  if (!r.ok) return { ok: false, status: r.status, code: r.code, message: r.message, loginEnabled, user: null, expiresAt, check, members: null };
  return {
    ok: true, status: loginEnabled ? 200 : 401, code: null, loginEnabled, user: r.user, expiresAt, check,
    message: loginEnabled ? 'Accepted: /v1 answers this person with their own values.' : 'The token is fine, but user login is OFF: /v1 refuses it (401) until you switch login on and save.',
    members: await memberRowsOf(r.user, row.memberProfileSourceId, row.memberOffersSourceId),
  };
}

// What the chosen member files hold for one person (the same keys as the /v1 merge: trimmed + lower-cased)
async function memberRowsOf(user: string, profileId: string | null, offersId: string | null) {
  if (!profileId && !offersId) return null;
  const person = personKey(user);
  const like = `${person.replace(/[\\%_]/g, (c) => `\\${c}`)}${KEY_SEP}%`;
  const [counts] = await prisma.$queryRaw<{ profile: boolean; offers: number }[]>`
    SELECT
      EXISTS (SELECT 1 FROM records r JOIN data_sources d ON d.id = r.data_source_id AND r.generation = d.active_generation
              WHERE d.id = ${profileId} AND r.external_id = ${person}) AS profile,
      (SELECT count(*)::int FROM records r JOIN data_sources d ON d.id = r.data_source_id AND r.generation = d.active_generation
       WHERE d.id = ${offersId} AND r.external_id LIKE ${like}) AS offers`;
  return { person, profileChosen: !!profileId, offersChosen: !!offersId, profile: counts.profile, offers: counts.offers };
}
