import { beforeEach, describe, expect, test, vi } from "vitest";

import { ROLES_ENUM } from "@/app/enums";

const { findFirstMock } = vi.hoisted(() => ({ findFirstMock: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ getDB: () => ({ query: { userTable: { findFirst: findFirstMock } } }) }));

const { ADMIN_ALERTS_INGEST_SCOPE, ADMIN_OPERATOR_SCOPE_NAMES } = await import("@/lib/api/admin-scopes");
const { assertAdminPrincipal, assertAnyAdminPrincipal } = await import("@/lib/admin/admin-principal");

function principalWith(scopes: string[]) {
  return { userId: "usr_1", audience: { type: "personal" }, scopes } as unknown as Parameters<
    typeof assertAnyAdminPrincipal
  >[0]["principal"];
}

beforeEach(() => {
  findFirstMock.mockResolvedValue({ role: ROLES_ENUM.ADMIN, bannedAt: null });
});

// An ingest key reaches only its own routes. It cannot open the MCP session or read the document.
describe("assertAnyAdminPrincipal", () => {
  test("refuses a credential whose only internal scope is the ingest scope", async () => {
    await expect(assertAnyAdminPrincipal({ principal: principalWith([ADMIN_ALERTS_INGEST_SCOPE]) }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test("admits each operator scope", async () => {
    for (const scope of ADMIN_OPERATOR_SCOPE_NAMES) {
      await expect(assertAnyAdminPrincipal({ principal: principalWith([scope]) })).resolves.toBeDefined();
    }
  });
});

describe("assertAdminPrincipal", () => {
  test("admits an ingest key on an operation that declares the ingest scope", async () => {
    await expect(assertAdminPrincipal({
      scope: ADMIN_ALERTS_INGEST_SCOPE,
      principal: principalWith([ADMIN_ALERTS_INGEST_SCOPE]),
    })).resolves.toBeDefined();
  });

  test("refuses an ingest key on any operator operation", async () => {
    for (const scope of ADMIN_OPERATOR_SCOPE_NAMES) {
      await expect(assertAdminPrincipal({ scope, principal: principalWith([ADMIN_ALERTS_INGEST_SCOPE]) }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });
});
