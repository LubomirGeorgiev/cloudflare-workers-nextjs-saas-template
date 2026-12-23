import { is } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import { expect, test } from "vitest";

import * as schema from "./schema";

// SQLite can change a default or a UNIQUE constraint only with a full table rebuild. On D1 the
// rebuild can fire ON DELETE cascades and pass the query time limit. These columns are older than the
// rule: their removal is itself a rebuild, so keep them, and add no new one.
const COLUMNS_WITH_OLD_DEFAULT = [
  "cms_entry.fields",
  "cms_entry.locale",
  "cms_entry.status",
  "cms_entry.updateCounter",
  "cms_entry_media.updateCounter",
  "cms_entry_tag.updateCounter",
  "cms_entry_version.fields",
  "cms_entry_version.updateCounter",
  "cms_media.updateCounter",
  "cms_navigation_item.sortOrder",
  "cms_navigation_item.updateCounter",
  "cms_navigation_redirect.statusCode",
  "cms_navigation_redirect.updateCounter",
  "cms_tag.locale",
  "cms_tag.updateCounter",
  "passkey_credential.updateCounter",
  "scheduled_job.updateCounter",
  "team.cancelAtPeriodEnd",
  "team.subscriptionPlanId",
  "team.updateCounter",
  "team_invitation.isSystemRole",
  "team_invitation.updateCounter",
  "team_membership.isActive",
  "team_membership.isSystemRole",
  "team_membership.updateCounter",
  "team_role.isEditable",
  "team_role.updateCounter",
  "user.role",
  "user.updateCounter",
];

const columns = Object.values(schema)
  .filter((value) => is(value, SQLiteTable))
  .map(getTableConfig)
  .flatMap((table) => table.columns.map((column) => ({ name: `${table.name}.${column.name}`, column })));

test("no new column has a database default; use `$defaultFn()` or pass the value", () => {
  const withDefault = columns.filter(({ column }) => column.default !== undefined).map(({ name }) => name);

  expect(new Set(withDefault)).toEqual(new Set(COLUMNS_WITH_OLD_DEFAULT));
});

test("no column is `.unique()`; use an independent `uniqueIndex()`", () => {
  expect(columns.filter(({ column }) => column.isUnique).map(({ name }) => name)).toEqual([]);
});
