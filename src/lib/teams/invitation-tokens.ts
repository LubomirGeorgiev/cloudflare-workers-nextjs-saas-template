import "server-only";

import { createBase64UrlToken, hashToken } from "@/utils/random-token";

// Invitation tokens are bearer credentials for team membership, so use the Web Crypto CSPRNG, as
// for session tokens. Only the SHA-256 hash is stored. The raw token is only in the email link.
const INVITATION_TOKEN_BYTES = 32;

export function generateInvitationToken(): string {
  return createBase64UrlToken(INVITATION_TOKEN_BYTES);
}

// Hash the raw token for storage/lookup. Mirrors session-id derivation in src/utils/auth.ts
// so a database read never exposes a usable bearer token.
export async function hashInvitationToken(token: string): Promise<string> {
  return hashToken(token);
}
