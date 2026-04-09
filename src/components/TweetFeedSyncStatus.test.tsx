// @vitest-environment jsdom
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import TweetFeed from "./TweetFeed";
import type { Tweet } from "../lib/supabase";

vi.useFakeTimers();

vi.mock("../hooks/useTweetFeed", () => ({
  useTweetFeed: () => ({
    source: "bookmarks",
    tweets: [
      {
        id: 1,
        tweet_id: "tweet-1",
        tweet_text: "Hello world",
        author_handle: "marko",
        author_display_name: "Marko",
        author_avatar_url: null,
        timestamp: "2026-02-27T10:00:00.000Z",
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
      } satisfies Tweet,
    ],
    loading: false,
    initialLoading: false,
    hasMore: false,
    search: "",
    setSearch: vi.fn(),
    selectedTags: [],
    setSelectedTags: vi.fn(),
    availableTags: [],
    loadMore: vi.fn(),
    refreshBookmarks: vi.fn(),
    refreshAllBookmarks: vi.fn(),
    lastSyncedAt: "2026-02-27T10:00:00.000Z",
    totalSyncedCount: 42,
    bookmarkSyncStatus: {
      state: "success",
      summary: "Checked 5 bookmarks from X. Added 2 new, skipped 3 repeats, failed 0.",
      inspectedCount: 5,
      newCount: 2,
      duplicateCount: 3,
      failedCount: 0,
      canonicalUpserted: 5,
      bookmarksCollectionId: "col-123",
      retriedWithoutOptionalFields: true,
      stopReason: "no_next_token",
      pageDiagnostics: [
        {
          page: 1,
          requestedPaginationToken: null,
          nextToken: null,
          fetchedCount: 5,
          firstTweetId: "tweet-5",
          lastTweetId: "tweet-1",
        },
      ],
      updatedAt: "2026-02-27T10:00:00.000Z",
    },
    isChecking: false,
    isConnected: true,
  }),
}));

describe("TweetFeed bookmark sync status", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.setSystemTime(new Date("2026-02-27T11:00:00.000Z"));
    (globalThis as { React?: typeof React }).React = React;
    class IntersectionObserverMock {
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", IntersectionObserverMock);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  it("renders sync persistence diagnostics in bookmarks mode", async () => {
    await act(async () => {
      root.render(<TweetFeed dataSource="bookmarks" />);
    });

    expect(container.textContent).toContain(
      "Checked 5 bookmarks from X. Added 2 new, skipped 3 repeats, failed 0."
    );
    expect(container.textContent).toContain("Checked: 5");
    expect(container.textContent).toContain("New: 2");
    expect(container.textContent).toContain("Repeats: 3");
    expect(container.textContent).toContain("Failed: 0");
    expect(container.textContent).toContain("retry_without_optional_fields=true");
    expect(container.textContent).toContain("collection_id=col-123");
    expect(container.textContent).toContain("sync_stop_reason=no_next_token");
    expect(container.textContent).toContain(
      "page_1=count:5 first:tweet-5 last:tweet-1 requested_token:null next_token:null"
    );
    expect(container.textContent).toContain("Last synced 1h ago");
    expect(container.textContent).toContain("Total synced: 42 bookmarks");
    expect(container.textContent).toContain("Sync Bookmarks");
    expect(container.textContent).toContain("Sync All Bookmarks");
  });

  it("explains when X returned fewer current bookmarks than Stashy has historically imported", async () => {
    await act(async () => {
      root.render(<TweetFeed dataSource="bookmarks" />);
    });

    expect(container.textContent).toContain(
      "X returned 5 current bookmarks on this sync, while Stashy still has 42 historically imported bookmarks."
    );
  });
});
