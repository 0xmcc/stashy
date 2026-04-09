import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const createClientMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: createClientMock,
}));

const FUTURE = String(Date.now() + 60_000);

function makeSelectEqMaybeSingleQuery<T>(data: T) {
  return {
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({ data, error: null }),
      }),
    }),
  };
}

function makeCollectionTweetsQuery(tweetIds: string[], count: number = tweetIds.length) {
  return {
    select: (_columns?: string, options?: { count?: string; head?: boolean }) => {
      if (options?.head) {
        return {
          eq: async () => ({ count, error: null }),
        };
      }

      return {
        eq: () => ({
          order: () => ({
            range: async () => ({
              data: tweetIds.map((tweetId) => ({ tweet_id: tweetId })),
              error: null,
            }),
          }),
        }),
      };
    },
  };
}

function makeRequest(cookieValues: Record<string, string>, cursor?: string): NextRequest {
  const url = new URL("http://localhost:3000/api/twitter/bookmarks");
  if (cursor) {
    url.searchParams.set("cursor", cursor);
  }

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

describe("/api/twitter/bookmarks", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    createClientMock.mockReset();
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SECRET_KEY;
  });

  it("returns 401 when user is not connected to X", async () => {
    const { GET } = await import("./route");
    const response = await GET(makeRequest({}));
    const payload = await response.json();

    expect(response.status).toBe(401);
    expect(payload.error).toContain("Not connected");
  });

  it("returns 401 when the access token has no expiry cookie", async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_KEY = "service-role-key";

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    createClientMock.mockReturnValue({
      from: vi.fn(),
    });

    const { GET } = await import("./route");
    const response = await GET(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(401);
    expect(payload.error).toContain("Not connected");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refreshes the session and returns cached bookmarks when the access cookie has expired away", async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_KEY = "service-role-key";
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

    const fromMock = vi.fn((table: string) => {
      if (table === "collections") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: "bookmarks-col" },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }

      if (table === "collection_tweets") {
        return makeCollectionTweetsQuery(["tweet-1"]);
      }

      if (table === "tweets") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: 1,
                  tweet_id: "tweet-1",
                  tweet_text: "Recovered bookmark",
                  author_handle: "marko",
                  author_display_name: "Marko",
                  author_avatar_url: null,
                  timestamp: "2026-01-01T00:00:00.000Z",
                  source_url: "https://x.com/marko/status/1",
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
                },
              ],
              error: null,
            }),
          }),
        };
      }

      return makeSelectEqMaybeSingleQuery(null);
    });

    createClientMock.mockReturnValue({
      from: fromMock,
    });

    const { GET } = await import("./route");
    const response = await GET(
      makeRequest({
        x_refresh_token: "refresh-token",
        x_user_id: "123",
        x_expires_at: "0",
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.tweets).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://api.x.com/2/oauth2/token");
    expect(response.cookies.get("x_access_token")?.value).toBe("fresh-access-token");
    expect(response.cookies.get("x_refresh_token")?.value).toBe("fresh-refresh-token");
    expect(response.cookies.get("x_expires_at")?.value).toBeTruthy();
  });

  it("returns 401 instead of 500 when token refresh fails", async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_KEY = "service-role-key";
    process.env.TWITTER_CLIENT_ID = "client-id";
    process.env.TWITTER_CLIENT_SECRET = "client-secret";

    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => "invalid refresh token",
    });
    vi.stubGlobal("fetch", fetchMock);

    createClientMock.mockReturnValue({
      from: vi.fn(),
    });

    const { GET } = await import("./route");
    const response = await GET(
      makeRequest({
        x_access_token: "expired-access-token",
        x_refresh_token: "refresh-token",
        x_user_id: "123",
        x_expires_at: "0",
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(401);
    expect(payload.error).toContain("Not connected");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns cached bookmarks without calling X API", async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_KEY = "service-role-key";

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const fromMock = vi.fn((table: string) => {
      if (table === "bookmark_sync_checkpoints") {
        return makeSelectEqMaybeSingleQuery({
          synced_at: "2026-02-27T10:00:00.000Z",
        });
      }

      if (table === "collections") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: "bookmarks-col" },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }

      if (table === "collection_tweets") {
        return makeCollectionTweetsQuery(["tweet-1"], 42);
      }

      if (table === "tweets") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: 1,
                  tweet_id: "tweet-1",
                  tweet_text: "Recovered bookmark",
                  author_handle: "marko",
                  author_display_name: "Marko",
                  author_avatar_url: null,
                  timestamp: "2026-01-01T00:00:00.000Z",
                  source_url: "https://x.com/marko/status/1",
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
                },
              ],
              error: null,
            }),
          }),
        };
      }

      return makeSelectEqMaybeSingleQuery(null);
    });

    createClientMock.mockReturnValue({
      from: fromMock,
    });

    const { GET } = await import("./route");
    const response = await GET(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
        x_expires_at: FUTURE,
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.tweets).toHaveLength(1);
    expect(payload.tweets[0].tweet_id).toBe("tweet-1");
    expect(payload.next_token).toBeNull();
    expect(payload.last_synced_at).toBe("2026-02-27T10:00:00.000Z");
    expect(payload.total_count).toBe(42);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to a null last_synced_at when bookmark_sync_checkpoints is missing", async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_KEY = "service-role-key";

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const fromMock = vi.fn((table: string) => {
      if (table === "bookmark_sync_checkpoints") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: null,
                error: {
                  code: "42P01",
                  details: null,
                  hint: null,
                  message: 'relation "public.bookmark_sync_checkpoints" does not exist',
                },
              }),
            }),
          }),
        };
      }

      if (table === "collections") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: "bookmarks-col" },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }

      if (table === "collection_tweets") {
        return makeCollectionTweetsQuery(["tweet-1"], 1);
      }

      if (table === "tweets") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: 1,
                  tweet_id: "tweet-1",
                  tweet_text: "Recovered bookmark",
                  author_handle: "marko",
                  author_display_name: "Marko",
                  author_avatar_url: null,
                  timestamp: "2026-01-01T00:00:00.000Z",
                  source_url: "https://x.com/marko/status/1",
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
                },
              ],
              error: null,
            }),
          }),
        };
      }

      return makeSelectEqMaybeSingleQuery(null);
    });

    createClientMock.mockReturnValue({
      from: fromMock,
    });

    const { GET } = await import("./route");
    const response = await GET(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
        x_expires_at: FUTURE,
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.last_synced_at).toBeNull();
    expect(payload.total_count).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns cached bookmarks when only SUPABASE_SECRET_KEY is configured", async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SECRET_KEY = "sb_secret_prod";

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const fromMock = vi.fn((table: string) => {
      if (table === "collections") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: "bookmarks-col" },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }

      if (table === "collection_tweets") {
        return makeCollectionTweetsQuery(["tweet-1"]);
      }

      if (table === "tweets") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: 1,
                  tweet_id: "tweet-1",
                  tweet_text: "Recovered bookmark",
                  author_handle: "marko",
                  author_display_name: "Marko",
                  author_avatar_url: null,
                  timestamp: "2026-01-01T00:00:00.000Z",
                  source_url: "https://x.com/marko/status/1",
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
                },
              ],
              error: null,
            }),
          }),
        };
      }

      return makeSelectEqMaybeSingleQuery(null);
    });

    createClientMock.mockReturnValue({
      from: fromMock,
    });

    const { GET } = await import("./route");
    const response = await GET(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
        x_expires_at: FUTURE,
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
    expect(payload.tweets).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns cached bookmarks in preserved bookmark order instead of tweet timestamp order", async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_KEY = "service-role-key";

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const fromMock = vi.fn((table: string) => {
      if (table === "collections") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: "bookmarks-col" },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }

      if (table === "collection_tweets") {
        return makeCollectionTweetsQuery(["tweet-older", "tweet-newer"]);
      }

      if (table === "tweets") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: 1,
                  tweet_id: "tweet-older",
                  tweet_text: "older",
                  author_handle: "marko",
                  author_display_name: "Marko",
                  author_avatar_url: null,
                  timestamp: "2026-01-01T00:00:00.000Z",
                  source_url: "https://x.com/marko/status/1",
                  media: [],
                  link_cards: [],
                  quoted_tweet_id: null,
                  quoted_tweet: null,
                  in_reply_to_tweet_id: null,
                  conversation_id: null,
                  raw_json: null,
                  tags: [],
                  notes: null,
                  saved_at: "2026-03-01T00:00:00.000Z",
                  created_at: null,
                },
                {
                  id: 2,
                  tweet_id: "tweet-newer",
                  tweet_text: "newer",
                  author_handle: "marko",
                  author_display_name: "Marko",
                  author_avatar_url: null,
                  timestamp: "2026-02-01T00:00:00.000Z",
                  source_url: "https://x.com/marko/status/2",
                  media: [],
                  link_cards: [],
                  quoted_tweet_id: null,
                  quoted_tweet: null,
                  in_reply_to_tweet_id: null,
                  conversation_id: null,
                  raw_json: null,
                  tags: [],
                  notes: null,
                  saved_at: "2026-01-01T00:00:00.000Z",
                  created_at: null,
                },
              ],
              error: null,
            }),
          }),
        };
      }

      return makeSelectEqMaybeSingleQuery(null);
    });

    createClientMock.mockReturnValue({
      from: fromMock,
    });

    const { GET } = await import("./route");
    const response = await GET(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
        x_expires_at: FUTURE,
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.tweets.map((tweet: { tweet_id: string }) => tweet.tweet_id)).toEqual([
      "tweet-older",
      "tweet-newer",
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("dedupes duplicate tweet ids in the first cached bookmarks page", async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_KEY = "service-role-key";

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const fromMock = vi.fn((table: string) => {
      if (table === "collections") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: "bookmarks-col" },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }

      if (table === "collection_tweets") {
        return makeCollectionTweetsQuery(["tweet-dup", "tweet-dup", "tweet-unique"]);
      }

      if (table === "tweets") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: 1,
                  tweet_id: "tweet-dup",
                  tweet_text: "duplicate row",
                  author_handle: "marko",
                  author_display_name: "Marko",
                  author_avatar_url: null,
                  timestamp: "2026-02-01T00:00:00.000Z",
                  source_url: "https://x.com/marko/status/1",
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
                },
                {
                  id: 2,
                  tweet_id: "tweet-unique",
                  tweet_text: "unique row",
                  author_handle: "marko",
                  author_display_name: "Marko",
                  author_avatar_url: null,
                  timestamp: "2026-01-01T00:00:00.000Z",
                  source_url: "https://x.com/marko/status/2",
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
                },
              ],
              error: null,
            }),
          }),
        };
      }

      return makeSelectEqMaybeSingleQuery(null);
    });

    createClientMock.mockReturnValue({
      from: fromMock,
    });

    const { GET } = await import("./route");
    const response = await GET(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
        x_expires_at: FUTURE,
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.tweets.map((tweet: { tweet_id: string }) => tweet.tweet_id)).toEqual([
      "tweet-dup",
      "tweet-unique",
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("derives article link card from raw_json when persisted link_cards are empty", async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_KEY = "service-role-key";

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const fromMock = vi.fn((table: string) => {
      if (table === "collections") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: "bookmarks-col" },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }

      if (table === "collection_tweets") {
        return makeCollectionTweetsQuery(["tweet-article-1"]);
      }

      if (table === "tweets") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: 10,
                  tweet_id: "tweet-article-1",
                  tweet_text: "https://t.co/7B7PDa1RqB",
                  author_handle: "nateliason",
                  author_display_name: "Nat Eliason",
                  author_avatar_url: null,
                  timestamp: "2026-02-02T15:53:37.000Z",
                  source_url: "https://x.com/nateliason/status/tweet-article-1",
                  media: [],
                  link_cards: [],
                  quoted_tweet_id: null,
                  quoted_tweet: null,
                  in_reply_to_tweet_id: null,
                  conversation_id: "tweet-article-1",
                  raw_json: {
                    id: "2018352113860927648",
                    text: "https://t.co/7B7PDa1RqB",
                    article: {
                      title: "Bring Your Own Agent: The Future of AI-Powered Apps",
                    },
                    entities: {
                      urls: [
                        {
                          url: "https://t.co/7B7PDa1RqB",
                          expanded_url: "http://x.com/i/article/2018347415263117312",
                          unwound_url: "https://x.com/i/article/2018347415263117312",
                          display_url: "x.com/i/article/2018...",
                        },
                      ],
                    },
                  },
                  tags: [],
                  notes: null,
                  saved_at: null,
                  created_at: null,
                },
              ],
              error: null,
            }),
          }),
        };
      }

      return makeSelectEqMaybeSingleQuery(null);
    });

    createClientMock.mockReturnValue({
      from: fromMock,
    });

    const { GET } = await import("./route");
    const response = await GET(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
        x_expires_at: FUTURE,
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.tweets).toHaveLength(1);
    expect(payload.tweets[0].link_cards).toHaveLength(1);
    expect(payload.tweets[0].link_cards[0]).toEqual({
      url: "https://x.com/i/article/2018347415263117312",
      title: "Bring Your Own Agent: The Future of AI-Powered Apps",
      description: "",
      image: "",
      site_name: "x.com",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to legacy owner_x_user_id column when owner_user_id is unavailable", async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_KEY = "service-role-key";

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    let collectionsSelectAttempt = 0;
    const fromMock = vi.fn((table: string) => {
      if (table === "collections") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => {
                  collectionsSelectAttempt += 1;
                  if (collectionsSelectAttempt === 1) {
                    return {
                      data: null,
                      error: { message: 'column "owner_user_id" of relation "collections" does not exist' },
                    };
                  }
                  return {
                    data: { id: "bookmarks-col" },
                    error: null,
                  };
                },
              }),
            }),
          }),
        };
      }

      if (table === "collection_tweets") {
        return makeCollectionTweetsQuery(["tweet-legacy-1"]);
      }

      if (table === "tweets") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: 2,
                  tweet_id: "tweet-legacy-1",
                  tweet_text: "Legacy owner column worked",
                  author_handle: "marko",
                  author_display_name: "Marko",
                  author_avatar_url: null,
                  timestamp: "2026-01-01T00:00:00.000Z",
                  source_url: "https://x.com/marko/status/2",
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
                },
              ],
              error: null,
            }),
          }),
        };
      }

      return makeSelectEqMaybeSingleQuery(null);
    });

    createClientMock.mockReturnValue({
      from: fromMock,
    });

    const { GET } = await import("./route");
    const response = await GET(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
        x_expires_at: FUTURE,
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.tweets).toHaveLength(1);
    expect(payload.tweets[0].tweet_id).toBe("tweet-legacy-1");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to legacy owner_x_user_id column when modern lookup returns empty error object", async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_KEY = "service-role-key";

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    let collectionsSelectAttempt = 0;
    const fromMock = vi.fn((table: string) => {
      if (table === "collections") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => {
                  collectionsSelectAttempt += 1;
                  if (collectionsSelectAttempt === 1) {
                    return { data: null, error: {} };
                  }
                  return {
                    data: { id: "bookmarks-col-legacy-empty-error" },
                    error: null,
                  };
                },
              }),
            }),
          }),
        };
      }

      if (table === "collection_tweets") {
        return makeCollectionTweetsQuery(["tweet-legacy-2"]);
      }

      if (table === "tweets") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: 3,
                  tweet_id: "tweet-legacy-2",
                  tweet_text: "Legacy fallback after empty error object",
                  author_handle: "marko",
                  author_display_name: "Marko",
                  author_avatar_url: null,
                  timestamp: "2026-01-01T00:00:00.000Z",
                  source_url: "https://x.com/marko/status/3",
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
                },
              ],
              error: null,
            }),
          }),
        };
      }

      return makeSelectEqMaybeSingleQuery(null);
    });

    createClientMock.mockReturnValue({
      from: fromMock,
    });

    const { GET } = await import("./route");
    const response = await GET(
      makeRequest({
        x_access_token: "access-token",
        x_user_id: "123",
        x_expires_at: FUTURE,
      })
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.tweets).toHaveLength(1);
    expect(payload.tweets[0].tweet_id).toBe("tweet-legacy-2");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
