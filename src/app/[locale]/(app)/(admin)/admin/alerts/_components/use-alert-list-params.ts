"use client";

import { useQueryStates, type inferParserType } from "nuqs";

import { ADMIN_ALERT_SEARCH_PARAMS } from "./alert-search-params";

/**
 * The list params in one nuqs state, so the server reloads on each change. A filter change drops
 * the cursor, because a cursor of the old filter can skip rows of the new one.
 */
export function useAlertListParams() {
  const [params, setParams] = useQueryStates(ADMIN_ALERT_SEARCH_PARAMS, { shallow: false });

  // The latest typed `q` goes with each filter change. That also ends its debounce, so a click
  // cannot drop text that is not in the URL yet.
  const setFilter = (update: AlertFilterUpdate) => {
    void setParams({ ...update, q: params.q, cursor: null });
  };

  return { params, setParams, setFilter };
}

type AlertFilterUpdate = Partial<Omit<inferParserType<typeof ADMIN_ALERT_SEARCH_PARAMS>, "cursor" | "q">>;
