/// <reference types="@cloudflare/vitest-plugin/types" />

import { env } from "cloudflare:workers";
import { createExecutionContext } from "cloudflare:test";

import { ROLES_ENUM } from "@/app/enums";
import { adminApiApp } from "@/api/admin";
import { adminApiDocument } from "@/api/admin/generated-document";
import { getDB } from "@/db";
import { apiKeyTable, userTable } from "@/db/schema";
import { deriveMcpTools } from "@/mcp/derive-tools";
import { generateApiKey } from "@/utils/api-key-format";

// Requests to the internal admin API for integration tests. Paths come from the internal document,
// so a fork that remounts the routes keeps the coverage.

const ORIGIN = "https://example.com";

export const adminApiTools = deriveMcpTools({ document: adminApiDocument() });

let seq = 0;

export function uid(prefix: string): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq}`;
}

// A renamed operationId must fail the suite loudly, not skip it.
export function pathFor({
  operationId,
  params = {},
}: {
  operationId: string;
  params?: Record<string, string>;
}): string {
  const tool = adminApiTools.find((candidate) => candidate.operationId === operationId);

  if (!tool) {
    throw new Error(`No internal route is mounted for ${operationId}`);
  }

  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`{${name}}`, encodeURIComponent(value)),
    tool.path,
  );
}

/** Written straight to D1: `createAdminApiKey` needs a cookie session the Workers test pool cannot make. */
export async function seedKey({
  userId,
  scopes,
  teamId,
}: {
  userId: string;
  scopes: string[];
  teamId?: string;
}): Promise<{ id: string; secret: string }> {
  const generated = await generateApiKey();
  const id = uid("akey");

  await getDB().insert(apiKeyTable).values({
    id,
    userId,
    name: "admin api integration",
    keyHash: generated.hash,
    keyPrefix: generated.prefix,
    last4: generated.last4,
    scopes,
    teamId,
  });

  return { id, secret: generated.secret };
}

/** A new staff user with an internal API key. */
export async function seedAdminKey(
  scopes: string[] = ["admin:read", "admin:write"],
): Promise<{ secret: string; userId: string }> {
  const userId = uid("usr");

  await getDB().insert(userTable).values({
    id: userId,
    email: `${userId}@example.com`,
    emailVerified: new Date(),
    role: ROLES_ENUM.ADMIN,
  });

  return { secret: (await seedKey({ userId, scopes })).secret, userId };
}

export async function send<TBody = Record<string, unknown>>({
  method = "GET",
  path,
  secret,
  body,
}: {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  secret: string;
  body?: unknown;
}): Promise<{ status: number; body: TBody }> {
  const response = await adminApiApp.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${secret}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    createExecutionContext(),
  );

  return { status: response.status, body: (await response.json()) as TBody };
}
