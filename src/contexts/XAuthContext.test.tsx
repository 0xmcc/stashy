// @vitest-environment jsdom
import React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { XAuthProvider, useXAuth } from "./XAuthContext";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function Harness() {
  const { isConnected, xHandle, isChecking, checkStatus } = useXAuth();

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          void checkStatus();
        }}
      >
        Check status
      </button>
      <p data-testid="connection-state">
        {isChecking ? "checking" : isConnected ? `connected:${xHandle ?? ""}` : "disconnected"}
      </p>
    </div>
  );
}

describe("XAuthProvider", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { React?: typeof React }).React = React;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("keeps the newest successful X status when overlapping checks resolve out of order", async () => {
    const firstResponse = deferred<{
      ok: boolean;
      json: () => Promise<{ connected: boolean; handle: string | null }>;
    }>();
    const secondResponse = deferred<{
      ok: boolean;
      json: () => Promise<{ connected: boolean; handle: string | null }>;
    }>();

    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => firstResponse.promise)
      .mockImplementationOnce(() => secondResponse.promise);

    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(
        <XAuthProvider>
          <Harness />
        </XAuthProvider>
      );
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("checking");

    await act(async () => {
      container.querySelector("button")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true })
      );
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      secondResponse.resolve({
        ok: true,
        json: async () => ({ connected: true, handle: "alice" }),
      });
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="connection-state"]')?.textContent).toBe(
      "connected:alice"
    );

    await act(async () => {
      firstResponse.resolve({
        ok: true,
        json: async () => ({ connected: false, handle: null }),
      });
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="connection-state"]')?.textContent).toBe(
      "connected:alice"
    );
  });
});
