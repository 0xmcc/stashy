import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const mapXBookmarksToTweetsMock = vi.fn();
const persistBookmarksForOwnerWithClientMock = vi.fn();
const createClientMock = vi.fn();

vi.mock("@/lib/twitter", () => ({
  mapXBookmarksToTweets: mapXBookmarksToTweetsMock,
}));

vi.mock("@/lib/bookmarkPersistence", () => ({
  persistBookmarksForOwnerWithClient: persistBookmarksForOwnerWithClientMock,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: createClientMock,
}));

function makeRequest(
  cookieValues: Record<string, string>,
  searchParams?: Record<string, string>
): NextRequest {
  const url = new URL("http://localhost:3000/api/twitter/bookmarks/sync");
  Object.entries(searchParams ?? {}).forEach(([key, value]) => {
    url.searchParams.set(key, value);
  });

  return {
    nextUrl: url,
    cookies: {
      get(name: string) {
        const value = cookieValues[name];
        return value ? { value } : undefined;
      },
    },
  } as unknown as NextRequest;
}

function makeMappedTweet(tweetId: string) {
  return {
    id: -1,
    tweet_id: tweetId,
    tweet_text: `tweet ${tweetId}`,
    author_handle: "marko",
    author_display_name: "Marko",
    author_avatar_url: null,
    timestamp: null,
    source_url: `https://x.com/marko/status/${tweetId}`,
    media: [],
    link_cards: [],
    quoted_tweet_id: null,
    quoted_tweet: null,
    in_reply_to_tweet_id: null,
    conversation_id: null,
    raw_json: null,
    tags: [],
    notes: null,
    saved_at: null,
    created_at: null,
  };
}

function makeXPage(tweetIds: string[], nextToken?: string) {
  return {
    data: tweetIds.map((id, index) => ({
      id,
      text: `tweet ${id}`,
      author_id: `author-${index + 1}`,
    })),
    includes: {
      users: tweetIds.map((id, index) => ({
        id: `author-${index + 1}`,
        username: `user${index + 1}`,
        name: `User ${id}`,
      })),
    },
    meta: nextToken ? { next_token: nextToken } : {},
  };
}

function createCheckpointSupabaseMock(checkpointTweetId: string | null = null) {
  const maybeSingleMock = vi.fn().mockResolvedValue({
    data: checkpointTweetId ? { newest_tweet_id: checkpointTweetId } : null,
    error: null,
  });
  const eqMock = vi.fn(() => ({
    maybeSingle: maybeSingleMock,
  }));
  const selectMock = vi.fn(() => ({
    eq: eqMock,
  }));
  const upsertMock = vi.fn().mockResolvedValue({
    data: null,
    error: null,
  });
  const fromMock = vi.fn((table: string) => {
    if (table === "bookmark_sync_checkpoints") {
      return {
        select: selectMock,
        upsert: upsertMock,
      };
    }

    return {
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
        })),
      })),
      upsert: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
  });

  return {
    supabase: { from: fromMock },
    fromMock,
    selectMock,
    eqMock,
    maybeSingleMock,
    upsertMock,
  };
}

describe("/api/twitter/bookmarks/sync", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    mapXBookmarksToTweetsMock.mockReset();
    persistBookmarksForOwnerWithClientMock.mockReset();
    createClientMock.mockReset();
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_KEY = "service-role-key";
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SECRET_KEY;
  });

  it("returns 401 when user is not connected to X", async () => {
    const { POST } = await import("./route");
    const response = await POST(makeRequest({}));
    const payload = await response.json();

    expect(response.status).toBe(401);
    expect(payload.error).toContain("Not connected");
  });

  it("requests quoted tweet media expansions from X so quote images can be mapped", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => makeXPage(["tweet-3"]),
    });
    vi.stubGlobal("fetch", fetchMock);

    mapXBookmarksToTweetsMock.mockReturnValueOnce([makeMappedTweet("tweet-3")]);
    persistBookmarksForOwnerWithClientMock.mockResolvedValueOnce({
      canonical_upserted: 1,
      membership_upserted: 1,
      membership_inserted: 1,
      membership_duplicates: 0,
      bookmarks_collection_id: "col-1",
      retried_without_optional_fields: false,
      used_legacy_owner_column: false,
    });

    const checkpointSupabase = createCheckpointSupabaseMock();
    createClientMock.mockReturnValue(checkpointSupabase.supabase);

    const { POST } = await import("./route");
    const response = await POST(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
      })
    );

    expect(response.status).toBe(200);
    const requestUrl = String(fetchMock.mock.calls[0]?.[0] ?? "");
    expect(requestUrl).toContain("expansions=");
    expect(requestUrl).toContain("referenced_tweets.id.attachments.media_keys");
  });

  it("paginates all pages when no checkpoint exists and stores the first tweet as the new checkpoint", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => makeXPage(["tweet-3", "tweet-2"], "page-2"),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => makeXPage(["tweet-1"]),
      });
    vi.stubGlobal("fetch", fetchMock);

    mapXBookmarksToTweetsMock
      .mockReturnValueOnce([makeMappedTweet("tweet-3"), makeMappedTweet("tweet-2")])
      .mockReturnValueOnce([makeMappedTweet("tweet-1")]);

    persistBookmarksForOwnerWithClientMock
      .mockResolvedValueOnce({
        canonical_upserted: 2,
        membership_upserted: 2,
        membership_inserted: 2,
        membership_duplicates: 0,
        bookmarks_collection_id: "col-1",
        retried_without_optional_fields: false,
        used_legacy_owner_column: false,
      })
      .mockResolvedValueOnce({
        canonical_upserted: 1,
        membership_upserted: 1,
        membership_inserted: 1,
        membership_duplicates: 0,
        bookmarks_collection_id: "col-1",
        retried_without_optional_fields: false,
        used_legacy_owner_column: false,
      });

    const checkpointSupabase = createCheckpointSupabaseMock();
    createClientMock.mockReturnValue(checkpointSupabase.supabase);

    const { POST } = await import("./route");
    const response = await POST(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0] ?? "")).not.toContain("pagination_token=");
    expect(String(fetchMock.mock.calls[1]?.[0] ?? "")).toContain("pagination_token=page-2");
    expect(mapXBookmarksToTweetsMock).toHaveBeenCalledTimes(2);
    expect(persistBookmarksForOwnerWithClientMock).toHaveBeenCalledTimes(2);
    expect(persistBookmarksForOwnerWithClientMock).toHaveBeenNthCalledWith(
      1,
      checkpointSupabase.supabase,
      "123",
      [makeMappedTweet("tweet-3"), makeMappedTweet("tweet-2")],
      expect.objectContaining({
        startIndex: 0,
        syncStartedAt: expect.any(String),
      })
    );
    expect(persistBookmarksForOwnerWithClientMock).toHaveBeenNthCalledWith(
      2,
      checkpointSupabase.supabase,
      "123",
      [makeMappedTweet("tweet-1")],
      expect.objectContaining({
        startIndex: 2,
        syncStartedAt: expect.any(String),
      })
    );
    expect(payload).toMatchObject({
      status: "ok",
      fetched_count: 3,
      persisted_count: 3,
      inspected_count: 3,
      new_count: 3,
      duplicate_count: 0,
      failed_count: 0,
      canonical_upserted: 3,
      bookmarks_collection_id: "col-1",
      retried_without_optional_fields: false,
      used_legacy_owner_column: false,
      pages_fetched: 2,
      stop_reason: "no_next_token",
    });
    expect(payload.page_diagnostics).toEqual([
      {
        page: 1,
        requested_pagination_token: null,
        next_token: "page-2",
        fetched_count: 2,
        first_tweet_id: "tweet-3",
        last_tweet_id: "tweet-2",
      },
      {
        page: 2,
        requested_pagination_token: "page-2",
        next_token: null,
        fetched_count: 1,
        first_tweet_id: "tweet-1",
        last_tweet_id: "tweet-1",
      },
    ]);
    expect(checkpointSupabase.maybeSingleMock).toHaveBeenCalledTimes(1);
    expect(checkpointSupabase.upsertMock).toHaveBeenCalledWith({
      user_id: "123",
      newest_tweet_id: "tweet-3",
      synced_at: expect.any(String),
    });
  });

  it("stops after the first page when the checkpoint tweet is found immediately", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => makeXPage(["tweet-5", "tweet-4", "tweet-3"], "page-2"),
    });
    vi.stubGlobal("fetch", fetchMock);

    mapXBookmarksToTweetsMock.mockReturnValueOnce([
      makeMappedTweet("tweet-5"),
      makeMappedTweet("tweet-4"),
      makeMappedTweet("tweet-3"),
    ]);

    persistBookmarksForOwnerWithClientMock.mockResolvedValueOnce({
      canonical_upserted: 3,
      membership_upserted: 3,
      membership_inserted: 3,
      membership_duplicates: 0,
      bookmarks_collection_id: "col-1",
      retried_without_optional_fields: false,
      used_legacy_owner_column: false,
    });

    const checkpointSupabase = createCheckpointSupabaseMock("tweet-4");
    createClientMock.mockReturnValue(checkpointSupabase.supabase);

    const { POST } = await import("./route");
    const response = await POST(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(persistBookmarksForOwnerWithClientMock).toHaveBeenCalledTimes(1);
    expect(payload.pages_fetched).toBe(1);
    expect(payload.fetched_count).toBe(3);
    expect(payload.stop_reason).toBe("checkpoint_reached");
    expect(checkpointSupabase.upsertMock).toHaveBeenCalledWith({
      user_id: "123",
      newest_tweet_id: "tweet-5",
      synced_at: expect.any(String),
    });
  });

  it("stops after the second page when the checkpoint tweet is found there", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => makeXPage(["tweet-6", "tweet-5"], "page-2"),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => makeXPage(["tweet-4", "tweet-3"], "page-3"),
      });
    vi.stubGlobal("fetch", fetchMock);

    mapXBookmarksToTweetsMock
      .mockReturnValueOnce([makeMappedTweet("tweet-6"), makeMappedTweet("tweet-5")])
      .mockReturnValueOnce([makeMappedTweet("tweet-4"), makeMappedTweet("tweet-3")]);

    persistBookmarksForOwnerWithClientMock
      .mockResolvedValueOnce({
        canonical_upserted: 2,
        membership_upserted: 2,
        membership_inserted: 2,
        membership_duplicates: 0,
        bookmarks_collection_id: "col-1",
        retried_without_optional_fields: false,
        used_legacy_owner_column: false,
      })
      .mockResolvedValueOnce({
        canonical_upserted: 2,
        membership_upserted: 2,
        membership_inserted: 2,
        membership_duplicates: 0,
        bookmarks_collection_id: "col-1",
        retried_without_optional_fields: false,
        used_legacy_owner_column: false,
      });

    const checkpointSupabase = createCheckpointSupabaseMock("tweet-3");
    createClientMock.mockReturnValue(checkpointSupabase.supabase);

    const { POST } = await import("./route");
    const response = await POST(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0] ?? "")).toContain("pagination_token=page-2");
    expect(persistBookmarksForOwnerWithClientMock).toHaveBeenCalledTimes(2);
    expect(payload.pages_fetched).toBe(2);
    expect(payload.fetched_count).toBe(4);
    expect(checkpointSupabase.upsertMock).toHaveBeenCalledWith({
      user_id: "123",
      newest_tweet_id: "tweet-6",
      synced_at: expect.any(String),
    });
  });

  it("crawls to exhaustion when the checkpoint tweet no longer exists and resets the checkpoint", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => makeXPage(["tweet-9", "tweet-8"], "page-2"),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => makeXPage(["tweet-7", "tweet-6"], "page-3"),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => makeXPage(["tweet-5"]),
      });
    vi.stubGlobal("fetch", fetchMock);

    mapXBookmarksToTweetsMock
      .mockReturnValueOnce([makeMappedTweet("tweet-9"), makeMappedTweet("tweet-8")])
      .mockReturnValueOnce([makeMappedTweet("tweet-7"), makeMappedTweet("tweet-6")])
      .mockReturnValueOnce([makeMappedTweet("tweet-5")]);

    persistBookmarksForOwnerWithClientMock
      .mockResolvedValueOnce({
        canonical_upserted: 2,
        membership_upserted: 2,
        membership_inserted: 2,
        membership_duplicates: 0,
        bookmarks_collection_id: "col-1",
        retried_without_optional_fields: false,
        used_legacy_owner_column: false,
      })
      .mockResolvedValueOnce({
        canonical_upserted: 2,
        membership_upserted: 2,
        membership_inserted: 2,
        membership_duplicates: 0,
        bookmarks_collection_id: "col-1",
        retried_without_optional_fields: false,
        used_legacy_owner_column: false,
      })
      .mockResolvedValueOnce({
        canonical_upserted: 1,
        membership_upserted: 1,
        membership_inserted: 1,
        membership_duplicates: 0,
        bookmarks_collection_id: "col-1",
        retried_without_optional_fields: false,
        used_legacy_owner_column: false,
      });

    const checkpointSupabase = createCheckpointSupabaseMock("tweet-missing");
    createClientMock.mockReturnValue(checkpointSupabase.supabase);

    const { POST } = await import("./route");
    const response = await POST(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(persistBookmarksForOwnerWithClientMock).toHaveBeenCalledTimes(3);
    expect(payload.pages_fetched).toBe(3);
    expect(payload.fetched_count).toBe(5);
    expect(checkpointSupabase.upsertMock).toHaveBeenCalledWith({
      user_id: "123",
      newest_tweet_id: "tweet-9",
      synced_at: expect.any(String),
    });
  });

  it("accepts SUPABASE_SECRET_KEY for bookmark persistence", async () => {
    delete process.env.SUPABASE_SERVICE_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.SUPABASE_SECRET_KEY = "sb_secret_prod";

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => makeXPage(["tweet-1"]),
    });
    vi.stubGlobal("fetch", fetchMock);

    mapXBookmarksToTweetsMock.mockReturnValue([makeMappedTweet("tweet-1")]);

    persistBookmarksForOwnerWithClientMock.mockResolvedValue({
      canonical_upserted: 1,
      membership_upserted: 1,
      membership_inserted: 1,
      membership_duplicates: 0,
      bookmarks_collection_id: "col-1",
      retried_without_optional_fields: false,
      used_legacy_owner_column: false,
    });

    const checkpointSupabase = createCheckpointSupabaseMock();
    createClientMock.mockReturnValue(checkpointSupabase.supabase);

    const { POST } = await import("./route");
    const response = await POST(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(createClientMock).toHaveBeenCalledWith(
      "https://example.supabase.co",
      "sb_secret_prod",
      expect.objectContaining({
        auth: expect.objectContaining({
          autoRefreshToken: false,
          persistSession: false,
        }),
      })
    );
    expect(persistBookmarksForOwnerWithClientMock).toHaveBeenCalledTimes(1);
    expect(payload.persisted_count).toBe(1);
    expect(payload.pages_fetched).toBe(1);
  });

  it("refreshes the X access token and retries when the bookmarks API returns 401", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: async () =>
          '{"title":"Unauthorized","type":"about:blank","status":401,"detail":"Unauthorized"}',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          access_token: "fresh-access-token",
          refresh_token: "fresh-refresh-token",
          expires_in: 7200,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => makeXPage(["tweet-1"]),
      });
    vi.stubGlobal("fetch", fetchMock);

    mapXBookmarksToTweetsMock.mockReturnValue([makeMappedTweet("tweet-1")]);

    persistBookmarksForOwnerWithClientMock.mockResolvedValue({
      canonical_upserted: 1,
      membership_upserted: 1,
      membership_inserted: 1,
      membership_duplicates: 0,
      bookmarks_collection_id: "col-1",
      retried_without_optional_fields: false,
      used_legacy_owner_column: false,
    });

    const checkpointSupabase = createCheckpointSupabaseMock();
    createClientMock.mockReturnValue(checkpointSupabase.supabase);

    process.env.TWITTER_CLIENT_ID = "client-id";
    process.env.TWITTER_CLIENT_SECRET = "client-secret";

    const { POST } = await import("./route");
    const response = await POST(
      makeRequest({
        x_access_token: "expired-access-token",
        x_refresh_token: "refresh-token",
        x_user_id: "123",
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[0]?.[1]?.headers?.Authorization)).toBe(
      "Bearer expired-access-token"
    );
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("https://api.x.com/2/oauth2/token");
    expect(String(fetchMock.mock.calls[1]?.[1]?.body)).toContain("grant_type=refresh_token");
    expect(String(fetchMock.mock.calls[1]?.[1]?.body)).toContain("refresh_token=refresh-token");
    expect(String(fetchMock.mock.calls[2]?.[1]?.headers?.Authorization)).toBe(
      "Bearer fresh-access-token"
    );
    expect(payload.status).toBe("ok");
    expect(payload.pages_fetched).toBe(1);
    expect(response.cookies.get("x_access_token")?.value).toBe("fresh-access-token");
    expect(response.cookies.get("x_refresh_token")?.value).toBe("fresh-refresh-token");
    expect(response.cookies.get("x_expires_at")?.value).toBeTruthy();
  });

  it("ignores the checkpoint during a full sync and returns new-versus-repeat counts", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => makeXPage(["tweet-6", "tweet-5"], "page-2"),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => makeXPage(["tweet-4", "tweet-3"]),
      });
    vi.stubGlobal("fetch", fetchMock);

    mapXBookmarksToTweetsMock
      .mockReturnValueOnce([makeMappedTweet("tweet-6"), makeMappedTweet("tweet-5")])
      .mockReturnValueOnce([makeMappedTweet("tweet-4"), makeMappedTweet("tweet-3")]);

    persistBookmarksForOwnerWithClientMock
      .mockResolvedValueOnce({
        canonical_upserted: 2,
        membership_upserted: 2,
        membership_inserted: 1,
        membership_duplicates: 1,
        bookmarks_collection_id: "col-1",
        retried_without_optional_fields: false,
        used_legacy_owner_column: false,
      })
      .mockResolvedValueOnce({
        canonical_upserted: 2,
        membership_upserted: 2,
        membership_inserted: 2,
        membership_duplicates: 0,
        bookmarks_collection_id: "col-1",
        retried_without_optional_fields: false,
        used_legacy_owner_column: false,
      });

    const checkpointSupabase = createCheckpointSupabaseMock("tweet-5");
    createClientMock.mockReturnValue(checkpointSupabase.supabase);

    const { POST } = await import("./route");
    const response = await POST(
      makeRequest(
        {
          x_access_token: "access-token",
          x_user_id: "123",
        },
        { full: "1" }
      )
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(payload).toMatchObject({
      status: "ok",
      fetched_count: 4,
      inspected_count: 4,
      persisted_count: 3,
      new_count: 3,
      duplicate_count: 1,
      failed_count: 0,
      pages_fetched: 2,
    });
    expect(checkpointSupabase.upsertMock).toHaveBeenCalledWith({
      user_id: "123",
      newest_tweet_id: "tweet-6",
      synced_at: expect.any(String),
    });
  });
});
