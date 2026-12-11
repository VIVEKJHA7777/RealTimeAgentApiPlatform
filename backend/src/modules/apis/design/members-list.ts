// Phase 9 (task 9.5): the people in an API's member files (for the Design preview's "Preview as").
// Person keys are stored trimmed + lower-cased (profile: the key; offers: the part before the separator), so a
// prefix search is a range on the records index. At most 20, sorted, from both files together.
import type { Api } from '../../../generated/prisma/client.js';
import { prisma } from '../../../lib/prisma.js';
import { KEY_SEP } from '../../data-sources/source-rules.js';

const LIMIT = 20;
export async function listMembers(api: Api, search: string) {
  const [login] = await prisma.$queryRaw<{ p: string | null; o: string | null }[]>`
    SELECT member_profile_source_id AS p, member_offers_source_id AS o FROM api_user_login WHERE api_id = ${api.id}`;
  const ids = [login?.p, login?.o].filter((x): x is string => !!x);
  if (!ids.length) return { members: [], filesChosen: false };
  const like = `${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await prisma.$queryRaw<{ person: string }[]>`
    SELECT DISTINCT split_part(r.external_id, ${KEY_SEP}, 1) AS person
    FROM records r JOIN data_sources d ON d.id = r.data_source_id AND r.generation = d.active_generation
    WHERE d.id = ANY(${ids}) AND d.organization_id = ${api.organizationId} AND r.external_id LIKE ${like}
    ORDER BY 1 LIMIT ${LIMIT}`;
  return { members: rows.map((r) => r.person), filesChosen: true };
}
