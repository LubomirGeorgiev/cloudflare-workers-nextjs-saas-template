import { createLoader, createSerializer, parseAsString, parseAsStringLiteral } from "nuqs/server";

import { ADMIN_ALERT_SEVERITIES } from "@/lib/admin-alerts/alert-kinds";
import { ADMIN_ALERT_LIST_STATES } from "@/lib/admin-alerts/alert-rules";

// No severity means all severities. The page opens on the unread alerts, the ones that need an
// action, so its state default is `unread` and not the `all` of `adminAlertListFilterFields`.
const ADMIN_ALERT_SEARCH_PARAMS = {
  severity: parseAsStringLiteral(Object.values(ADMIN_ALERT_SEVERITIES)),
  state: parseAsStringLiteral(Object.values(ADMIN_ALERT_LIST_STATES))
    .withDefault(ADMIN_ALERT_LIST_STATES.UNREAD),
  cursor: parseAsString,
};

export const loadAdminAlertSearchParams = createLoader(ADMIN_ALERT_SEARCH_PARAMS);

export const serializeAdminAlertSearchParams = createSerializer(ADMIN_ALERT_SEARCH_PARAMS);
