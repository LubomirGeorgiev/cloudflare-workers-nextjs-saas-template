import { createLoader, createSerializer, parseAsString, parseAsStringLiteral } from "nuqs/server";

import {
  ADMIN_ALERT_KINDS,
  ADMIN_ALERT_SEVERITIES,
  ADMIN_ALERT_SOURCES,
  type AdminAlertKind,
} from "@/lib/admin-alerts/alert-kinds";
import { ADMIN_ALERT_COMMENT_FILTERS, ADMIN_ALERT_LAST_SEEN_WINDOWS } from "@/lib/admin-alerts/alert-list-filter";
import { ADMIN_ALERT_LIST_STATES } from "@/lib/admin-alerts/alert-rules";

// No severity means all severities. The page opens on the unread alerts, the ones that need an
// action, so its state default is `unread` and not the `all` of `adminAlertListFilterFields`.
// The other names are the same as the query names of `adminListAlerts`.
export const ADMIN_ALERT_SEARCH_PARAMS = {
  severity: parseAsStringLiteral(Object.values(ADMIN_ALERT_SEVERITIES)),
  state: parseAsStringLiteral(Object.values(ADMIN_ALERT_LIST_STATES))
    .withDefault(ADMIN_ALERT_LIST_STATES.UNREAD),
  cursor: parseAsString,
  source: parseAsStringLiteral(Object.values(ADMIN_ALERT_SOURCES)),
  kind: parseAsStringLiteral(Object.keys(ADMIN_ALERT_KINDS) as AdminAlertKind[]),
  subjectId: parseAsString,
  comments: parseAsStringLiteral(Object.values(ADMIN_ALERT_COMMENT_FILTERS)),
  lastSeen: parseAsStringLiteral(Object.values(ADMIN_ALERT_LAST_SEEN_WINDOWS)),
  q: parseAsString,
};

export const loadAdminAlertSearchParams = createLoader(ADMIN_ALERT_SEARCH_PARAMS);

export const serializeAdminAlertSearchParams = createSerializer(ADMIN_ALERT_SEARCH_PARAMS);

export type AdminAlertSearchParams = Awaited<ReturnType<typeof loadAdminAlertSearchParams>>;
