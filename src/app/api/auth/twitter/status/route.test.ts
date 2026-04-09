import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { GET } from "./route";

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

describe("GET /api/auth/twitter/status", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    delete process.env.TWITTER_CLIENT_ID;
    delete process.env.TWITTER_CLIENT_SECRET;
  });

  it("runs dynamically in the node runtime so cookie-based auth status is not cached", async () => {
    const routeModule = await import("./route");

    expect(routeModule.dynamic).toBe("force-dynamic");
    expect(routeModule.runtime).toBe("nodejs");
  });

  it("returns connected=true with handle when all valid cookies are present", async () => {
    const response = await GET(
      makeRequest({
        x_access_token: "tok",
        x_user_id: "u1",
        x_user_handle: "alice",
        x_expires_at: FUTURE,
      })
    );
    const body = await response.json();
    expect(body).toEqual({ connected: true, handle: "alice" });
  });

  it("returns connected=false with handle=null when no cookies are set", async () => {
    const response = await GET(makeRequest());
    const body = await response.json();
    expect(body).toEqual({ connected: false, handle: null });
  });

  it("returns connected=false when access token cookie is missing", async () => {
    const response = await GET(
      makeRequest({ x_user_id: "u1", x_user_handle: "alice", x_expires_at: FUTURE })
    );
    const body = await response.json();
    expect(body).toEqual({ connected: false, handle: null });
  });

  it("returns connected=false when access token has no expiry cookie", async () => {
    const response = await GET(
      makeRequest({
        x_access_token: "tok",
        x_user_id: "u1",
        x_user_handle: "alice",
      })
    );
    const body = await response.json();
    expect(body).toEqual({ connected: false, handle: null });
  });

  it("returns connected=false when token is expired", async () => {
    const response = await GET(
      makeRequest({
        x_access_token: "tok",
        x_user_id: "u1",
        x_user_handle: "alice",
        x_expires_at: PAST,
      })
    );
    const body = await response.json();
    expect(body).toEqual({ connected: false, handle: null });
  });

  it("refreshes an expired access token when a refresh token is available", async () => {
    process.env.TWITTER_CLIENT_ID = "client-id";
    process.env.TWITTER_CLIENT_SECRET = "client-secret";

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: "fresh-access-token",
        refresh_token: "fresh-refresh-token",
        expires_in: 7200,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(
      makeRequest({
        x_access_token: "expired-access-token",
        x_refresh_token: "refresh-token",
        x_user_id: "u1",
        x_user_handle: "alice",
        x_expires_at: PAST,
      })
    );
    const body = await response.json();

    expect(body).toEqual({ connected: true, handle: "alice" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://api.x.com/2/oauth2/token");
    expect(response.cookies.get("x_access_token")?.value).toBe("fresh-access-token");
    expect(response.cookies.get("x_refresh_token")?.value).toBe("fresh-refresh-token");
    expect(response.cookies.get("x_expires_at")?.value).toBeTruthy();
  });

  it("returns connected=false when refresh fails", async () => {
    process.env.TWITTER_CLIENT_ID = "client-id";
    process.env.TWITTER_CLIENT_SECRET = "client-secret";

    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => "invalid refresh token",
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(
      makeRequest({
        x_access_token: "expired-access-token",
        x_refresh_token: "refresh-token",
        x_user_id: "u1",
        x_user_handle: "alice",
        x_expires_at: PAST,
      })
    );
    const body = await response.json();

    expect(body).toEqual({ connected: false, handle: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns handle=null when not connected even if handle cookie exists", async () => {
    const response = await GET(makeRequest({ x_user_handle: "alice", x_expires_at: PAST }));
    const body = await response.json();
    expect(body.handle).toBeNull();
  });
});
