// Phase 9 (task 9.2c): the member side of a design (fields' `member.offers` / `member.profile`).
// A design may read columns of the two member files chosen in the API's login settings. Like the data
// guard (column-guard.ts) for the public file, three places keep them consistent:
//   1. saving the design: the files must be chosen and have the columns   → 400 DESIGN_INVALID
//   2. saving the login settings: a file the design reads can't be dropped / swapped for one without
//      those columns                                                       → 409 USER_LOGIN_IN_USE
//   3. a new version of a member file (replace upload / import switch): it must keep those columns
//      (column-guard.ts: apisMissingColumns covers member files too)
// Lock order everywhere: the API row (FOR UPDATE) first, then data source rows (FOR SHARE).
import type { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import type { StoredDesign } from './design.schemas.js';

type Db = Prisma.TransactionClient | typeof prisma;
export type MemberKind = 'profile' | 'offers';
export const KIND_LABEL: Record<MemberKind, string> = { profile: 'member profile', offers: 'member offers' };

// The member columns a design reads, per file (each once, design order).
export function memberColumnsOf(design: StoredDesign | null): Record<MemberKind, string[]> {
  const out = { profile: new Set<string>(), offers: new Set<string>() };
  for (const f of design?.fields ?? []) {
    if (f.member?.profile) out.profile.add(f.member.profile);
    if (f.member?.offers) out.offers.add(f.member.offers);
  }
  return { profile: [...out.profile], offers: [...out.offers] };
}
export const usesMembers = (design: StoredDesign | null) => (design?.fields ?? []).some((f) => f.member);

// The API's chosen member files and their columns (null = not chosen). lock = FOR SHARE on the login row
// and the files' rows: inside a design save, neither can change until it commits.
export type MemberFiles = Record<MemberKind, { id: string; name: string; columns: string[] } | null>;
export async function memberFilesOf(db: Db, apiId: string, lock: boolean): Promise<MemberFiles> {
  const forShare = lock ? 'FOR SHARE' : '';
  const [login] = await (db as typeof prisma).$queryRawUnsafe<{ p: string | null; o: string | null }[]>(
    `SELECT member_profile_source_id AS p, member_offers_source_id AS o FROM api_user_login WHERE api_id = $1 ${forShare}`, apiId);
  return { profile: await fileOf(db, login?.p ?? null, forShare), offers: await fileOf(db, login?.o ?? null, forShare) };
}
async function fileOf(db: Db, id: string | null, forShare: string) {
  if (!id) return null;
  const [row] = await (db as typeof prisma).$queryRawUnsafe<{ id: string; name: string; columns: string[] }[]>(
    `SELECT id, name, columns FROM data_sources WHERE id = $1 ${forShare}`, id);
  return row ?? null;
}

// Problems of a design's member side against the chosen files (field paths as the save form uses them).
export function checkMemberSources(design: StoredDesign, files: MemberFiles) {
  const problems: { field: string; message: string }[] = [];
  design.fields.forEach((f, i) => {
    for (const kind of ['offers', 'profile'] as const) {
      const column = f.member?.[kind];
      if (!column) continue;
      const file = files[kind];
      if (!file) problems.push({ field: `fields.${i}.member.${kind}`, message: `"${f.responseKey}" reads the ${KIND_LABEL[kind]} file, but the API's login settings have none chosen` });
      else if (!file.columns.includes(column)) problems.push({ field: `fields.${i}.member.${kind}`, message: `"${f.responseKey}": the ${KIND_LABEL[kind]} file "${file.name}" has no column "${column}"` });
    }
  });
  return problems;
}

// For the login-settings save: which design member columns the NEW choice of files would break.
export function memberColumnsBroken(design: StoredDesign | null, files: MemberFiles) {
  const need = memberColumnsOf(design);
  return (['profile', 'offers'] as const).flatMap((kind) => {
    if (!need[kind].length) return [];
    const file = files[kind];
    const missing = file ? need[kind].filter((c) => !file.columns.includes(c)) : need[kind];
    return missing.length ? [{ kind, file: file?.name ?? null, missing }] : [];
  });
}

// For the member-file guard (column-guard.ts): APIs whose design reads this file as a member file and
// needs a column `columns` doesn't have.
export async function apisMissingMemberColumns(db: Db, dataSourceId: string, columns: string[]) {
  const apis = await db.api.findMany({
    where: { userLogin: { OR: [{ memberProfileSourceId: dataSourceId }, { memberOffersSourceId: dataSourceId }] } },
    select: { name: true, slug: true, design: true, userLogin: { select: { memberProfileSourceId: true, memberOffersSourceId: true } } },
    orderBy: { name: 'asc' },
  });
  const available = new Set(columns);
  return apis
    .map((api) => {
      const need = memberColumnsOf(api.design as StoredDesign | null);
      const cols = [
        ...(api.userLogin?.memberProfileSourceId === dataSourceId ? need.profile : []),
        ...(api.userLogin?.memberOffersSourceId === dataSourceId ? need.offers : []),
      ];
      return { name: api.name, slug: api.slug, missing: [...new Set(cols)].filter((c) => !available.has(c)) };
    })
    .filter((api) => api.missing.length > 0);
}
