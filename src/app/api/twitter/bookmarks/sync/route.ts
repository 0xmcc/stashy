import { NextRequest, NextResponse } from "next/server";
import { mapXBookmarksToTweets } from "@/lib/twitter";
import { persistBookmarksForOwnerWithClient } from "@/lib/bookmarkPersistence";
import { getServiceSupabase } from "@/lib/serviceSupabase";
import {
  refreshTwitterAccessToken,
  setTwitterSessionCookies,
} from "@/lib/twitterAuth";

export const runtime = "nodejs";

interface BookmarkResponse {
  data?: unknown[];
  includes?: {
    users?: unknown[];
    media?: unknown[];
    tweets?: unknown[];
  };
  meta?: {
    next_token?: string;
  };
}

class XBookmarksFetchError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "XBookmarksFetchError";
  }
}

async function fetchBookmarksFromX(
  accessToken: string,
  userId: string,
  paginationToken?: string
): Promise<BookmarkResponse> {
  const url = new URL(`https://api.x.com/2/users/${userId}/bookmarks`);
  url.searchParams.set(
    "tweet.fields",
    "created_at,public_metrics,entities,in_reply_to_user_id,conversation_id,referenced_tweets,attachments,article"
  );
  url.searchParams.set(
    "expansions",
    "author_id,attachments.media_keys,referenced_tweets.id,referenced_tweets.id.author_id"
  );
  url.searchParams.set("user.fields", "name,username,profile_image_url");
  url.searchParams.set("media.fields", "url,preview_image_url,type,width,height");
  url.searchParams.set("max_results", "100");
  if (paginationToken) {
    url.searchParams.set("pagination_token", paginationToken);
  }

  const response = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    cache: "no-store",
  });

  if (!response.ok) {
    const details = await response.text();
    throw new XBookmarksFetchError(`Bookmarks fetch failed: ${details}`, response.status);
  }

  return (await response.json()) as BookmarkResponse;
}

export async function POST(request: NextRequest) {
  const isFullSync = ["1", "true"].includes(
    request.nextUrl.searchParams.get("full")?.toLowerCase() ?? ""
  );
  const accessTokenCookie = request.cookies.get("x_access_token")?.value;
  const refreshTokenCookie = request.cookies.get("x_refresh_token")?.value;
  const userId = request.cookies.get("x_user_id")?.value;

  if ((!accessTokenCookie && !refreshTokenCookie) || !userId) {
    return NextResponse.json({ error: "Not connected to X." }, { status: 401 });
  }

  try {
    let accessToken = accessTokenCookie;
    let refreshedSession: Awaited<ReturnType<typeof refreshTwitterAccessToken>> | null = null;

    if (!accessToken && refreshTokenCookie) {
      refreshedSession = await refreshTwitterAccessToken(refreshTokenCookie);
      accessToken = refreshedSession.access_token;
    }

    const supabase = getServiceSupabase();
    if (!supabase) {
      throw new Error("Supabase service client is not configured");
    }

    const { data: checkpointRow, error: checkpointError } = await supabase
      .from("bookmark_sync_checkpoints")
      .select("newest_tweet_id")
      .eq("user_id", userId)
      .maybeSingle();

    if (checkpointError) {
      throw checkpointError;
    }

    const checkpoint = isFullSync ? null : checkpointRow?.newest_tweet_id ?? null;
    let paginationToken: string | undefined;
    let firstTweetId: string | null = null;
    const syncStartedAt = new Date().toISOString();
    let pageCount = 0;
    let fetchedCount = 0;
    let persistedCount = 0;
    let duplicateCount = 0;
    const failedCount = 0;
    let canonicalUpserted = 0;
    let retriedWithoutOptionalFields = false;
    let usedLegacyOwnerColumn = false;
    let bookmarksCollectionId = "";

    while (true) {
      let payload: BookmarkResponse;

      try {
        payload = await fetchBookmarksFromX(accessToken as string, userId, paginationToken);
      } catch (error) {
        if (
          error instanceof XBookmarksFetchError &&
          error.status === 401 &&
          refreshTokenCookie &&
          !refreshedSession &&
          !paginationToken
        ) {
          refreshedSession = await refreshTwitterAccessToken(refreshTokenCookie);
          accessToken = refreshedSession.access_token;
          payload = await fetchBookmarksFromX(accessToken, userId, paginationToken);
        } else {
          throw error;
        }
      }

      const tweets = mapXBookmarksToTweets(
        payload.data as Parameters<typeof mapXBookmarksToTweets>[0],
        payload.includes as Parameters<typeof mapXBookmarksToTweets>[1]
      );

      if (!tweets.length) {
        break;
      }

      if (pageCount === 0) {
        firstTweetId = tweets[0]?.tweet_id ?? null;
      }

      const persistence = await persistBookmarksForOwnerWithClient(supabase, userId, tweets, {
        syncStartedAt,
        startIndex: fetchedCount,
      });

      fetchedCount += tweets.length;
      persistedCount += persistence.membership_inserted;
      duplicateCount += persistence.membership_duplicates;
      canonicalUpserted += persistence.canonical_upserted;
      pageCount += 1;
      retriedWithoutOptionalFields =
        retriedWithoutOptionalFields || persistence.retried_without_optional_fields;
      usedLegacyOwnerColumn =
        usedLegacyOwnerColumn || persistence.used_legacy_owner_column;
      if (persistence.bookmarks_collection_id) {
        bookmarksCollectionId = persistence.bookmarks_collection_id;
      }

      if (checkpoint && tweets.some((tweet) => tweet.tweet_id === checkpoint)) {
        break;
      }

      if (!payload.meta?.next_token) {
        break;
      }

      paginationToken = payload.meta.next_token;
    }

    if (firstTweetId) {
      const { error: upsertError } = await supabase.from("bookmark_sync_checkpoints").upsert({
        user_id: userId,
        newest_tweet_id: firstTweetId,
        synced_at: new Date().toISOString(),
      });

      if (upsertError) {
        throw upsertError;
      }
    }

    const response = NextResponse.json({
      status: "ok",
      fetched_count: fetchedCount,
      inspected_count: fetchedCount,
      persisted_count: persistedCount,
      new_count: persistedCount,
      duplicate_count: duplicateCount,
      failed_count: failedCount,
      canonical_upserted: canonicalUpserted,
      bookmarks_collection_id: bookmarksCollectionId,
      retried_without_optional_fields: retriedWithoutOptionalFields,
      used_legacy_owner_column: usedLegacyOwnerColumn,
      pages_fetched: pageCount,
    });

    if (refreshedSession) {
      setTwitterSessionCookies(response, refreshedSession, refreshTokenCookie);
    }

    response.headers.set("Cache-Control", "no-store, max-age=0");
    return response;
  } catch (error) {
    console.error("Bookmarks sync route error:", error);
    const details = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json(
      {
        error: "Failed to sync bookmarks from X.",
        details,
      },
      { status: 502 }
    );
  }
}
