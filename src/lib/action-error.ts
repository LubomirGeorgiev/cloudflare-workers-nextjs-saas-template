import type { Messages } from "use-intl/core";

// Dotted path to every string leaf of the message catalog, e.g.
// "Client.Dashboard.Teams.errorJoinLimit". Non-string leaves (arrays used via
// `t.raw`) are excluded — they can't be error messages.
type LeafPaths<T> = {
  [K in keyof T & string]: T[K] extends string
    ? K
    : T[K] extends readonly unknown[]
      ? never
      : `${K}.${LeafPaths<T[K]>}`;
}[keyof T & string];

export type ActionErrorMessageKey = LeafPaths<Messages>;

export type ActionErrorMessageParams = Record<string, string | number>;

interface ActionErrorKeyedMessage {
  key: ActionErrorMessageKey;
  params?: ActionErrorMessageParams;
}

export type ActionErrorMessage = string | ActionErrorKeyedMessage;

// Prefer the `(code, { key, params })` form: the throw site stays sync and does not translate.
// `actionClient` translates the key in `handleServerError` and sends it as a stable `reason`. The
// older plain-string form passes through untranslated.
export class ActionError extends Error {
  readonly code: string;
  readonly messageKey?: ActionErrorMessageKey;
  readonly messageParams?: ActionErrorMessageParams;

  constructor(code: string, message: ActionErrorMessage) {
    if (typeof message === "string") {
      super(message);
    } else {
      // `Error.message` holds the raw key (+ params) for server logs; the
      // user-facing translation happens in `handleServerError`.
      super(message.params ? `${message.key} ${JSON.stringify(message.params)}` : message.key);
      this.messageKey = message.key;
      this.messageParams = message.params;
    }
    this.name = "ActionError";
    this.code = code;
  }
}
