import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { ensureTwitterSession } from "./twitterAuth";

function makeRequest(cookies: Record<string, string> = {}): NextRequest {
  return {
    cookies: {
      get(name: string) {
        const value = cookies[name];
        return value !== undefined ? { value } : undefined;
      },
    },
  } as unknown as NextRequest;
}

const FUTURE = String(Date.now() + 60_000);
const PAST = String(Date.now() - 1_000);

describe("ensureTwitterSession", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    delete process.env.TWITTER_CLIENT_ID;
    delete process.env.TWITTER_CLIENT_SECRET;
  });

  it("treats a session without x_expires_at as disconnected when it cannot be refreshed", async () => {
    const session = await ensureTwitterSession(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "u1",
      })
    );

    expect(session.connected).toBe(false);
    expect(session.refreshedToken).toBeNull();
  });

  it("treats a session with an invalid x_expires_at as disconnected when it cannot be refreshed", async () => {
    const session = await ensureTwitterSession(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "u1",
        x_expires_at: "not-a-number",
      })
    );

    expect(session.connected).toBe(false);
    expect(session.refreshedToken).toBeNull();
  });

  it("returns a connected session when the access token has a valid future expiry", async () => {
    const session = await ensureTwitterSession(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "u1",
        x_expires_at: FUTURE,
      })
    );

    expect(session.connected).toBe(true);
    expect(session.refreshedToken).toBeNull();
  });

  it("returns disconnected when token refresh fails", async () => {
    process.env.TWITTER_CLIENT_ID = "client-id";
    process.env.TWITTER_CLIENT_SECRET = "client-secret";

    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => "invalid refresh token",
    });
    vi.stubGlobal("fetch", fetchMock);

    const session = await ensureTwitterSession(
      makeRequest({
        x_access_token: "expired-token",
        x_refresh_token: "refresh-token",
        x_user_id: "u1",
        x_expires_at: PAST,
      })
    );

    expect(session.connected).toBe(false);
    expect(session.refreshedToken).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
