import { NextRequest, NextResponse } from "next/server";
import { ensureTwitterSession, setTwitterSessionCookies } from "@/lib/twitterAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const session = await ensureTwitterSession(request);
    const response = NextResponse.json(
      {
        connected: session.connected,
        handle: session.connected ? session.handle : null,
      },
      {
        headers: {
          "Cache-Control": "no-store, max-age=0",
        },
      }
    );

    if (session.refreshedToken) {
      setTwitterSessionCookies(response, session.refreshedToken, session.refreshToken);
    }

    return response;
  } catch (error) {
    console.error("Twitter status route error:", error);
    return NextResponse.json(
      {
        connected: false,
        handle: null,
      },
      {
        headers: {
          "Cache-Control": "no-store, max-age=0",
        },
      }
    );
  }
}
