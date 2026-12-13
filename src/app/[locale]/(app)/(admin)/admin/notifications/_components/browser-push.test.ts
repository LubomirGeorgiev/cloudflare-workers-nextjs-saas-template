import { describe, expect, test } from "vitest";

import { base64UrlToBytes, hasStaleServerKey } from "./browser-push";

// Two P-256 public keys in the base64url form of `VAPID_PUBLIC_KEY`.
const SERVER_KEY = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const ROTATED_KEY = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";

describe("base64UrlToBytes", () => {
  test("decodes the URL-safe alphabet with no padding", () => {
    expect([...base64UrlToBytes("-_8")]).toEqual([0xfb, 0xff]);
    expect(base64UrlToBytes(SERVER_KEY)).toHaveLength(65);
  });
});

describe("hasStaleServerKey", () => {
  test("is false for a subscription made with the key of the server", () => {
    expect(hasStaleServerKey({ subscriptionKey: base64UrlToBytes(SERVER_KEY).buffer, vapidPublicKey: SERVER_KEY }))
      .toBe(false);
  });

  test("is true after a key rotation", () => {
    expect(hasStaleServerKey({ subscriptionKey: base64UrlToBytes(ROTATED_KEY).buffer, vapidPublicKey: SERVER_KEY }))
      .toBe(true);
  });

  test("is false when the browser does not report the key", () => {
    expect(hasStaleServerKey({ subscriptionKey: null, vapidPublicKey: SERVER_KEY })).toBe(false);
  });
});
