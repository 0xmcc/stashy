import { useState, useEffect, useCallback } from "react";
import type { Tweet } from "../lib/supabase";
import { useXAuth } from "../contexts/XAuthContext";

interface BookmarksPayload {
  tweets: Tweet[];
  next_token: string | null;
  last_synced_at?: string | null;
  total_count?: number | null;
}

interface BookmarkSyncSuccessPayload {
  status: "ok";
  fetched_count: number;
  inspected_count: number;
  persisted_count: number;
  new_count: number;
  duplicate_count: number;
  failed_count: number;
  canonical_upserted: number;
  bookmarks_collection_id: string;
  retried_without_optional_fields: boolean;
  used_legacy_owner_column: boolean;
  pages_fetched: number;
  stop_reason?: "checkpoint_reached" | "no_next_token" | "empty_page";
  page_diagnostics?: Array<{
    page: number;
    requested_pagination_token: string | null;
    next_token: string | null;
    fetched_count: number;
    first_tweet_id: string | null;
    last_tweet_id: string | null;
  }>;
}

interface BookmarkSyncErrorPayload {
  error: string;
  details?: string;
}

export interface BookmarkSyncStatus {
  state: "syncing" | "success" | "error";
  summary: string;
  inspectedCount?: number;
  newCount?: number;
  duplicateCount?: number;
  failedCount?: number;
  canonicalUpserted?: number;
  bookmarksCollectionId?: string;
  retriedWithoutOptionalFields?: boolean;
  usedLegacyOwnerColumn?: boolean;
  pagesFetched?: number;
  stopReason?: "checkpoint_reached" | "no_next_token" | "empty_page";
  pageDiagnostics?: Array<{
    page: number;
    requestedPaginationToken: string | null;
    nextToken: string | null;
    fetchedCount: number;
    firstTweetId: string | null;
    lastTweetId: string | null;
  }>;
  errorDetails?: string;
  updatedAt: string;
}

export interface UseBookmarkFeedReturn {
  tweets: Tweet[];
  loading: boolean;
  initialLoading: boolean;
  hasMore: boolean;
  lastSyncedAt: string | null;
  totalSyncedCount: number | null;
  bookmarkSyncStatus: BookmarkSyncStatus | null;
  isConnected: boolean;
  isChecking: boolean;
  loadMore: () => void;
  refreshBookmarks: () => Promise<void>;
  refreshAllBookmarks: () => Promise<void>;
}

export function useBookmarkFeed(): UseBookmarkFeedReturn {
  const { isConnected, isChecking, checkStatus } = useXAuth();

  const [tweets, setTweets] = useState<Tweet[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [hasMore, setHasMore] = useState(true);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [totalSyncedCount, setTotalSyncedCount] = useState<number | null>(null);
  const [bookmarkSyncStatus, setBookmarkSyncStatus] = useState<BookmarkSyncStatus | null>(null);

  const formatCount = useCallback((count: number, singular: string, plural: string) => {
    return `${count} ${count === 1 ? singular : plural}`;
  }, []);

  const loadBookmarkTweets = useCallback(
    async (cursorToken: string | null, append: boolean) => {
      setLoading(true);
      try {
        const url = cursorToken
          ? `/api/twitter/bookmarks?cursor=${encodeURIComponent(cursorToken)}`
          : "/api/twitter/bookmarks";

        const response = await fetch(url, { cache: "no-store" });
        if (!response.ok) {
          if (response.status === 401) {
            setTweets((prev) => (append ? prev : []));
            setHasMore(false);
            await checkStatus();
          }
          setLoading(false);
          setInitialLoading(false);
          return;
        }

        const payload = (await response.json()) as BookmarksPayload;
        setLastSyncedAt(payload.last_synced_at ?? null);
        setTotalSyncedCount(
          typeof payload.total_count === "number" ? payload.total_count : null
        );
        setTweets((prev) => (append ? [...prev, ...payload.tweets] : payload.tweets));
        setCursor(payload.next_token || null);
        setHasMore(Boolean(payload.next_token));
      } catch (error) {
        console.error("Failed to load X bookmarks:", error);
        if (!append) setTweets([]);
        setHasMore(false);
      } finally {
        setLoading(false);
        setInitialLoading(false);
      }
    },
    [checkStatus]
  );

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  useEffect(() => {
    setCursor(null);
    setTweets([]);

    if (isChecking) {
      setInitialLoading(true);
      return;
    }

    if (!isConnected) {
      setHasMore(false);
      setLastSyncedAt(null);
      setTotalSyncedCount(null);
      setInitialLoading(false);
      return;
    }

    setHasMore(true);
    setInitialLoading(true);
    loadBookmarkTweets(null, false);
  }, [isConnected, isChecking, loadBookmarkTweets]);

  const loadMore = useCallback(() => {
    if (loading || !hasMore || !isConnected || !cursor) return;
    loadBookmarkTweets(cursor, true);
  }, [loading, hasMore, isConnected, cursor, loadBookmarkTweets]);

  const syncBookmarks = useCallback(async (fullSync: boolean) => {
    if (!isConnected) return;
    setCursor(null);
    setHasMore(true);
    setInitialLoading(true);
    setBookmarkSyncStatus({
      state: "syncing",
      summary: fullSync
        ? "Syncing all bookmarks from X and reconciling with the database..."
        : "Syncing bookmarks from X since the last checkpoint...",
      updatedAt: new Date().toISOString(),
    });
    try {
      const syncResponse = await fetch(
        fullSync ? "/api/twitter/bookmarks/sync?full=1" : "/api/twitter/bookmarks/sync",
        {
          method: "POST",
          cache: "no-store",
        }
      );
      const payload = (await syncResponse.json()) as
        | BookmarkSyncSuccessPayload
        | BookmarkSyncErrorPayload;

      if (!syncResponse.ok) {
        setBookmarkSyncStatus({
          state: "error",
          summary: "error" in payload ? payload.error : "Bookmark sync failed.",
          errorDetails:
            "details" in payload && payload.details ? payload.details : undefined,
          updatedAt: new Date().toISOString(),
        });
      } else {
        const success = payload as BookmarkSyncSuccessPayload;
        setBookmarkSyncStatus({
          state: "success",
          summary:
            success.pages_fetched > 1
              ? `Checked ${formatCount(success.inspected_count ?? success.fetched_count, "bookmark", "bookmarks")} from X across ${formatCount(success.pages_fetched, "page", "pages")}. Added ${success.new_count ?? success.persisted_count} new, skipped ${success.duplicate_count ?? 0} ${(success.duplicate_count ?? 0) === 1 ? "repeat" : "repeats"}, failed ${success.failed_count ?? 0}.`
              : `Checked ${formatCount(success.inspected_count ?? success.fetched_count, "bookmark", "bookmarks")} from X. Added ${success.new_count ?? success.persisted_count} new, skipped ${success.duplicate_count ?? 0} ${(success.duplicate_count ?? 0) === 1 ? "repeat" : "repeats"}, failed ${success.failed_count ?? 0}.`,
          inspectedCount: success.inspected_count ?? success.fetched_count,
          newCount: success.new_count ?? success.persisted_count,
          duplicateCount: success.duplicate_count ?? 0,
          failedCount: success.failed_count ?? 0,
          canonicalUpserted: success.canonical_upserted,
          bookmarksCollectionId: success.bookmarks_collection_id,
          retriedWithoutOptionalFields: success.retried_without_optional_fields,
          usedLegacyOwnerColumn: success.used_legacy_owner_column,
          pagesFetched: success.pages_fetched,
          stopReason: success.stop_reason,
          pageDiagnostics: success.page_diagnostics?.map((entry) => ({
            page: entry.page,
            requestedPaginationToken: entry.requested_pagination_token,
            nextToken: entry.next_token,
            fetchedCount: entry.fetched_count,
            firstTweetId: entry.first_tweet_id,
            lastTweetId: entry.last_tweet_id,
          })),
          updatedAt: new Date().toISOString(),
        });
      }

      if (!syncResponse.ok && syncResponse.status === 401) {
        await checkStatus();
      }
    } catch (error) {
      console.error("Failed to sync bookmarks from X:", error);
      setBookmarkSyncStatus({
        state: "error",
        summary: "Bookmark sync request failed.",
        errorDetails: error instanceof Error ? error.message : "Unknown error",
        updatedAt: new Date().toISOString(),
      });
    }
    await loadBookmarkTweets(null, false);
  }, [isConnected, loadBookmarkTweets, checkStatus, formatCount]);

  const refreshBookmarks = useCallback(async () => {
    await syncBookmarks(false);
  }, [syncBookmarks]);

  const refreshAllBookmarks = useCallback(async () => {
    await syncBookmarks(true);
  }, [syncBookmarks]);

  return {
    tweets,
    loading,
    initialLoading,
    hasMore,
    lastSyncedAt,
    totalSyncedCount,
    bookmarkSyncStatus,
    isConnected,
    isChecking,
    loadMore,
    refreshBookmarks,
    refreshAllBookmarks,
  };
}
