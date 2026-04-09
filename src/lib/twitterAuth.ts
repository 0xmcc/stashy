import type { NextRequest, NextResponse } from "next/server";

export const TWITTER_OAUTH_CALLBACK_COOKIE = "x_oauth_callback_url";

type RequestLike = Pick<NextRequest, "url">;
type RequestWithCookies = Pick<NextRequest, "cookies">;

export interface TwitterTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

export interface TwitterSessionCookies {
  accessToken: string | null;
  refreshToken: string | null;
  userId: string | null;
  handle: string | null;
  expiresAt: number | null;
}

export interface EnsuredTwitterSession extends TwitterSessionCookies {
  connected: boolean;
  refreshedToken: TwitterTokenResponse | null;
}

export function buildTwitterCallbackUrl(request: RequestLike): string {
  return new URL("/api/auth/twitter/callback", request.url).toString();
}

export function readTwitterSessionCookies(
  request: RequestWithCookies
): TwitterSessionCookies {
  const expiresAtRaw = request.cookies.get("x_expires_at")?.value;
  const expiresAt = expiresAtRaw ? Number(expiresAtRaw) : null;

  return {
    accessToken: request.cookies.get("x_access_token")?.value ?? null,
    refreshToken: request.cookies.get("x_refresh_token")?.value ?? null,
    userId: request.cookies.get("x_user_id")?.value ?? null,
    handle: request.cookies.get("x_user_handle")?.value ?? null,
    expiresAt:
      typeof expiresAt === "number" && Number.isFinite(expiresAt) && expiresAt > 0
        ? expiresAt
        : null,
  };
}

function buildDisconnectedSession(
  session: TwitterSessionCookies
): EnsuredTwitterSession {
  return {
    ...session,
    connected: false,
    refreshedToken: null,
  };
}

function hasUsableTwitterAccessToken(session: TwitterSessionCookies): boolean {
  return Boolean(
    session.accessToken &&
      typeof session.expiresAt === "number" &&
      session.expiresAt > Date.now()
  );
}

export function resolveTwitterCallbackUrl(
  request: RequestLike,
  storedCallbackUrl?: string | null
): string {
  const derived = new URL(buildTwitterCallbackUrl(request));

  if (!storedCallbackUrl) {
    return derived.toString();
  }

  try {
    const stored = new URL(storedCallbackUrl);
    if (
      stored.origin === derived.origin &&
      stored.pathname === "/api/auth/twitter/callback"
    ) {
      return stored.toString();
    }
  } catch {
    // Ignore invalid cookie values and fall back to the live request origin.
  }

  return derived.toString();
}

export async function refreshTwitterAccessToken(
  refreshToken: string
): Promise<TwitterTokenResponse> {
  const clientId = process.env.TWITTER_CLIENT_ID;
  const clientSecret = process.env.TWITTER_CLIENT_SECRET;

  if (!clientId) {
    throw new Error("Missing Twitter OAuth client id.");
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
  });

  const headers: HeadersInit = {
    "Content-Type": "application/x-www-form-urlencoded",
  };

  if (clientSecret) {
    const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    headers.Authorization = `Basic ${credentials}`;
  }

  const response = await fetch("https://api.x.com/2/oauth2/token", {
    method: "POST",
    headers,
    body,
    cache: "no-store",
  });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`Twitter token refresh failed: ${details}`);
  }

  return (await response.json()) as TwitterTokenResponse;
}

export async function ensureTwitterSession(
  request: RequestWithCookies
): Promise<EnsuredTwitterSession> {
  const session = readTwitterSessionCookies(request);

  if (!session.userId) {
    return buildDisconnectedSession(session);
  }

  if (hasUsableTwitterAccessToken(session)) {
    return {
      ...session,
      connected: true,
      refreshedToken: null,
    };
  }

  if (!session.refreshToken) {
    return buildDisconnectedSession(session);
  }

  try {
    const refreshedToken = await refreshTwitterAccessToken(session.refreshToken);
    const expiresIn = refreshedToken.expires_in ?? 7200;

    return {
      ...session,
      accessToken: refreshedToken.access_token,
      refreshToken: refreshedToken.refresh_token ?? session.refreshToken,
      expiresAt: Date.now() + expiresIn * 1000,
      connected: true,
      refreshedToken,
    };
  } catch {
    return buildDisconnectedSession(session);
  }
}

export function setTwitterSessionCookies(
  response: NextResponse,
  token: TwitterTokenResponse,
  existingRefreshToken?: string | null
) {
  const secure = process.env.NODE_ENV === "production";
  const expiresIn = token.expires_in ?? 7200;
  const expiresAt = Date.now() + expiresIn * 1000;

  response.cookies.set("x_access_token", token.access_token, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    maxAge: expiresIn,
    path: "/",
  });

  const refreshToken = token.refresh_token ?? existingRefreshToken;
  if (refreshToken) {
    response.cookies.set("x_refresh_token", refreshToken, {
      httpOnly: true,
      secure,
      sameSite: "lax",
      maxAge: 60 * 60 * 24 * 90,
      path: "/",
    });
  }

  response.cookies.set("x_expires_at", String(expiresAt), {
    httpOnly: true,
    secure,
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 90,
    path: "/",
  });
}
