// Phase 9 (task 9.4b): a signed-in user's own values in /v1's answer (user mode only; service calls never get here).
// For each field with a `member` value source (9.2c), per asked product:
//   1. the person's OFFERS row for this product exists and the field names an offers column → that cell,
//      EVEN IF EMPTY (D9-12: what the file says is what the person gets)
//   2. else the person's PROFILE row exists and the field names a profile column → that cell (even if empty)
//   3. else the product's public value (sourceColumn; none for a member-only field, D9-15)
// The chosen value then goes through the SAME buildResponse as public values: conversion to the field's type,
// mismatch rule, default and empty rule. How: each personal field reads a private column of a copied row.
// Two indexed lookups (in parallel): the offers rows for exactly (person, asked ids), the profile row.
import { prisma } from '../../lib/prisma.js';
import type { StoredRow } from '../apis/design/build-response.js';
import type { StoredDesign } from '../apis/design/design.schemas.js';
import { offerKey, personKey } from '../data-sources/source-rules.js';

export type MemberFiles = { profileSourceId: string | null; offersSourceId: string | null };
export type MemberStats = { profile: boolean; offers: number }; // for the call log: what was found for this person

const PRIVATE = (i: number) => `\u0000member${i}`; // can't clash with a real column (no file header has \u0000)

// The design as /v1 runs it for a member: personal fields read their private column (cached per design version)
const plans = new Map<string, { design: StoredDesign; personal: number[] }>();
// key null: not cached (9.5: the Design preview runs an UNSAVED draft; the saved version's plan would be wrong)
function planOf(key: string | null, design: StoredDesign) {
  let plan = key === null ? undefined : plans.get(key);
  if (!plan) {
    const personal = design.fields.flatMap((f, i) => (f.member ? [i] : []));
    plan = { personal, design: { ...design, fields: design.fields.map((f, i) => (f.member ? { ...f, sourceColumn: PRIVATE(i) } : f)) } };
    if (key !== null) {
      if (plans.size > 1_000) plans.clear();
      plans.set(key, plan);
    }
  }
  return plan;
}
export const isPrivateColumn = (column: string | null) => !!column && column.startsWith('\u0000member');

async function rowsOf(sourceId: string, keys: string[]) {
  if (!keys.length) return [];
  return prisma.$queryRaw<{ external_id: string; data: Record<string, string | null> }[]>`
    SELECT r.external_id, r.data FROM records r
    WHERE r.data_source_id = ${sourceId}
      AND r.generation = (SELECT active_generation FROM data_sources WHERE id = ${sourceId})
      AND r.external_id = ANY(${keys})`;
}

export async function mergeMembers(input: {
  apiId: string; designVersion: number | null; design: StoredDesign; idColumn: string; // designVersion null = a draft (no cache)
  user: string; ids: string[]; rowsById: Map<string, StoredRow>; files: MemberFiles;
}): Promise<{ design: StoredDesign; rowsById: Map<string, StoredRow>; stats: MemberStats; from: Map<string, string> } | null> {
  const plan = planOf(input.designVersion === null ? null : `${input.apiId}:${input.designVersion}`, input.design);
  if (!plan.personal.length) return null; // no personal field: the public answer, as is
  const { profileSourceId, offersSourceId } = input.files;
  const person = personKey(input.user);
  const [offers, profile] = await Promise.all([
    offersSourceId ? rowsOf(offersSourceId, input.ids.map((id) => offerKey(person, id))) : [],
    profileSourceId ? rowsOf(profileSourceId, [person]) : [],
  ]);
  const offerByProduct = new Map(offers.map((r) => [r.external_id.slice(person.length + 1), r.data])); // key = person + SEP + product
  const profileData = profile[0]?.data ?? null;

  const merged = new Map<string, StoredRow>();
  const from = new Map<string, string>(); // `${id}\u0000${private column}` → "offers › member_price" (the preview's notes, 9.5)
  for (const [id, row] of input.rowsById) {
    const data: Record<string, string | null> = { ...row.data };
    const offer = offerByProduct.get(id) ?? null;
    for (const i of plan.personal) {
      const f = input.design.fields[i];
      let value: string | null;
      let source: string;
      if (offer && f.member!.offers) { value = offer[f.member!.offers] ?? null; source = `offers › ${f.member!.offers}`; } // a row that exists wins, even blank
      else if (profileData && f.member!.profile) { value = profileData[f.member!.profile] ?? null; source = `profile › ${f.member!.profile}`; }
      else { value = f.sourceColumn === null ? null : f.sourceColumn === input.idColumn ? row.externalId : (row.data[f.sourceColumn] ?? null); source = f.sourceColumn === null ? '(no public value)' : f.sourceColumn; }
      data[PRIVATE(i)] = value;
      from.set(`${id}\u0000${PRIVATE(i)}`, source);
    }
    merged.set(id, { externalId: row.externalId, data });
  }
  return { design: plan.design, rowsById: merged, stats: { profile: profileData !== null, offers: offers.length }, from };
}
