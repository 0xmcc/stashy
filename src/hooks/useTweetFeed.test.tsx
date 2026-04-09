// @vitest-environment jsdom
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useTweetFeed } from "./useTweetFeed";

const {
  checkStatusMock,
  fetchTweetsMock,
  fetchAllTagsMock,
} = vi.hoisted(() => ({
  checkStatusMock: vi.fn(),
  fetchTweetsMock: vi.fn(),
  fetchAllTagsMock: vi.fn(),
}));

vi.mock("../contexts/XAuthContext", () => ({
  useXAuth: () => ({
    isConnected: true,
    isChecking: false,
    checkStatus: checkStatusMock,
  }),
}));

vi.mock("../lib/supabase", () => ({
  fetchTweets: fetchTweetsMock,
  fetchAllTags: fetchAllTagsMock,
}));

// ---------------------------------------------------------------------------
// Harness: bookmarks — exposes refresh + sync status
// ---------------------------------------------------------------------------
function BookmarksHarness() {
  const feed = useTweetFeed("bookmarks");
  const refreshBookmarks =
    "refreshBookmarks" in feed
      ? (feed as { refreshBookmarks: () => Promise<void> }).refreshBookmarks
      : async () => {};
  const refreshAllBookmarks =
    "refreshAllBookmarks" in feed
      ? (feed as { refreshAllBookmarks: () => Promise<void> }).refreshAllBookmarks
      : async () => {};
  const bookmarkSyncStatus =
    "bookmarkSyncStatus" in feed
      ? (feed as { bookmarkSyncStatus: { summary: string } | null }).bookmarkSyncStatus
      : null;
  const lastSyncedAt =
    "lastSyncedAt" in feed ? (feed as { lastSyncedAt: string | null }).lastSyncedAt : null;
  const totalSyncedCount =
    "totalSyncedCount" in feed ? (feed as { totalSyncedCount: number | null }).totalSyncedCount : null;
  const stopReason =
    "bookmarkSyncStatus" in feed
      ? (feed as { bookmarkSyncStatus: { stopReason?: string } | null }).bookmarkSyncStatus?.stopReason
      : null;
  const pageDiagnostics =
    "bookmarkSyncStatus" in feed
      ? (feed as { bookmarkSyncStatus: { pageDiagnostics?: Array<{ page: number; fetchedCount: number; nextToken: string | null }> } | null }).bookmarkSyncStatus?.pageDiagnostics
      : undefined;

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          void refreshBookmarks();
        }}
      >
        Sync
      </button>
      <button
        type="button"
        onClick={() => {
          void refreshAllBookmarks();
        }}
      >
        Full Sync
      </button>
      <p data-testid="status-summary">{bookmarkSyncStatus?.summary || ""}</p>
      <p data-testid="last-synced">{lastSyncedAt || ""}</p>
      <p data-testid="total-synced">{totalSyncedCount ?? ""}</p>
      <p data-testid="stop-reason">{stopReason || ""}</p>
      <p data-testid="page-diagnostics">
        {pageDiagnostics?.map((entry) => `${entry.page}:${entry.fetchedCount}:${entry.nextToken ?? "null"}`).join("|") || ""}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Harness: stash — exposes setSearch + setSelectedTags
// ---------------------------------------------------------------------------
function StashHarness() {
  const feed = useTweetFeed("stash");
  const setSearch =
    "setSearch" in feed
      ? (feed as { setSearch: (s: string) => void }).setSearch
      : () => {};
  const setSelectedTags =
    "setSelectedTags" in feed
      ? (feed as { setSelectedTags: (t: string[]) => void }).setSelectedTags
      : () => {};

  return (
    <div>
      <button data-testid="set-search" onClick={() => setSearch("cats")}>
        Set search
      </button>
      <button data-testid="set-tags" onClick={() => setSelectedTags(["tag1"])}>
        Set tags
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared setup helpers
// ---------------------------------------------------------------------------
function makeBeforeEach() {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  return {
    setup() {
      vi.restoreAllMocks();
      checkStatusMock.mockReset();
      fetchTweetsMock.mockReset();
      fetchAllTagsMock.mockReset();
      fetchAllTagsMock.mockResolvedValue([]);
      fetchTweetsMock.mockResolvedValue({ tweets: [], hasMore: false });

      class IntersectionObserverMock {
        observe() {}
        disconnect() {}
      }
      vi.stubGlobal("IntersectionObserver", IntersectionObserverMock);
      (globalThis as { React?: typeof React }).React = React;
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;

      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);

      return { get container() { return container; }, get root() { return root; } };
    },
    teardown() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

// ---------------------------------------------------------------------------
// Bookmarks sync (existing test, preserved)
// ---------------------------------------------------------------------------
describe("useTweetFeed bookmarks sync", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const helpers = makeBeforeEach();

  beforeEach(() => {
    const refs = helpers.setup();
    container = refs.container;
    root = refs.root;
  });

  it("calls incremental sync endpoint before reloading bookmarks feed", async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/twitter/bookmarks/sync") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            status: "ok",
            fetched_count: 1,
            inspected_count: 1,
            persisted_count: 0,
            new_count: 0,
            duplicate_count: 1,
            failed_count: 0,
            canonical_upserted: 1,
            bookmarks_collection_id: "col-1",
            retried_without_optional_fields: false,
            used_legacy_owner_column: false,
            pages_fetched: 1,
          }),
        });
      }

      if (url.startsWith("/api/twitter/bookmarks")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ tweets: [], next_token: null }),
        });
      }

      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(<BookmarksHarness />);
    });

    // Ignore initial automatic bookmarks load on mount.
    fetchMock.mockClear();

    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent === "Sync"
    );
    expect(button).not.toBeUndefined();

    await act(async () => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/twitter/bookmarks/sync");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST" });
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/twitter/bookmarks");
    expect(container.textContent).toContain(
      "Checked 1 bookmark from X. Added 0 new, skipped 1 repeat, failed 0."
    );

    helpers.teardown();
  });

  it("calls full sync endpoint before reloading bookmarks feed", async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/twitter/bookmarks/sync?full=1") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            status: "ok",
            fetched_count: 2,
            inspected_count: 2,
            persisted_count: 2,
            new_count: 2,
            duplicate_count: 0,
            failed_count: 0,
            canonical_upserted: 2,
            bookmarks_collection_id: "col-1",
            retried_without_optional_fields: false,
            used_legacy_owner_column: false,
            pages_fetched: 1,
          }),
        });
      }

      if (url.startsWith("/api/twitter/bookmarks")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ tweets: [], next_token: null }),
        });
      }

      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(<BookmarksHarness />);
    });

    fetchMock.mockClear();

    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent === "Full Sync"
    );
    expect(button).not.toBeUndefined();

    await act(async () => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/twitter/bookmarks/sync?full=1");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST" });
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/twitter/bookmarks");

    helpers.teardown();
  });

  it("captures bookmark cache metadata from the cached bookmarks payload on mount", async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/twitter/bookmarks")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            tweets: [],
            next_token: null,
            last_synced_at: "2026-02-27T10:00:00.000Z",
            total_count: 42,
          }),
        });
      }

      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(<BookmarksHarness />);
    });

    expect(
      container.querySelector('[data-testid="last-synced"]')?.textContent
    ).toBe("2026-02-27T10:00:00.000Z");
    expect(
      container.querySelector('[data-testid="total-synced"]')?.textContent
    ).toBe("42");

    helpers.teardown();
  });

  it("shows page count in the sync summary when the sync spans multiple pages", async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/twitter/bookmarks/sync") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            status: "ok",
            fetched_count: 150,
            inspected_count: 150,
            persisted_count: 25,
            new_count: 25,
            duplicate_count: 125,
            failed_count: 0,
            canonical_upserted: 150,
            bookmarks_collection_id: "col-1",
            retried_without_optional_fields: false,
            used_legacy_owner_column: false,
            pages_fetched: 2,
          }),
        });
      }

      if (url.startsWith("/api/twitter/bookmarks")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ tweets: [], next_token: null }),
        });
      }

      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(<BookmarksHarness />);
    });

    fetchMock.mockClear();

    const button = container.querySelector("button");
    expect(button?.textContent).toBe("Sync");

    await act(async () => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(container.textContent).toContain(
      "Checked 150 bookmarks from X across 2 pages. Added 25 new, skipped 125 repeats, failed 0."
    );

    helpers.teardown();
  });

  it("captures pagination diagnostics from a sync response", async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/twitter/bookmarks/sync?full=1") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            status: "ok",
            fetched_count: 3,
            inspected_count: 3,
            persisted_count: 0,
            new_count: 0,
            duplicate_count: 3,
            failed_count: 0,
            canonical_upserted: 3,
            bookmarks_collection_id: "col-1",
            retried_without_optional_fields: false,
            used_legacy_owner_column: false,
            pages_fetched: 2,
            stop_reason: "no_next_token",
            page_diagnostics: [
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
            ],
          }),
        });
      }

      if (url.startsWith("/api/twitter/bookmarks")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ tweets: [], next_token: null }),
        });
      }

      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });

    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(<BookmarksHarness />);
    });

    fetchMock.mockClear();

    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent === "Full Sync"
    );
    expect(button).not.toBeUndefined();

    await act(async () => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(container.querySelector('[data-testid="stop-reason"]')?.textContent).toBe(
      "no_next_token"
    );
    expect(container.querySelector('[data-testid="page-diagnostics"]')?.textContent).toBe(
      "1:2:page-2|2:1:null"
    );

    helpers.teardown();
  });
});

// ---------------------------------------------------------------------------
// Stash feed characterization tests
// ---------------------------------------------------------------------------
describe("useTweetFeed stash", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const helpers = makeBeforeEach();

  beforeEach(() => {
    const refs = helpers.setup();
    container = refs.container;
    root = refs.root;
  });

  it("calls fetchTweets on mount with page 0 and empty search", async () => {
    await act(async () => {
      root.render(<StashHarness />);
    });

    expect(fetchTweetsMock).toHaveBeenCalledWith(0, "", []);

    helpers.teardown();
  });

  it("re-fetches with page 0 when search changes", async () => {
    await act(async () => {
      root.render(<StashHarness />);
    });

    fetchTweetsMock.mockClear();

    const btn = container.querySelector('[data-testid="set-search"]') as HTMLElement;
    await act(async () => {
      btn.click();
    });

    expect(fetchTweetsMock).toHaveBeenCalledWith(0, "cats", []);

    helpers.teardown();
  });

  it("re-fetches with page 0 when tag filter changes", async () => {
    await act(async () => {
      root.render(<StashHarness />);
    });

    fetchTweetsMock.mockClear();

    const btn = container.querySelector('[data-testid="set-tags"]') as HTMLElement;
    await act(async () => {
      btn.click();
    });

    expect(fetchTweetsMock).toHaveBeenCalledWith(0, "", ["tag1"]);

    helpers.teardown();
  });
});
