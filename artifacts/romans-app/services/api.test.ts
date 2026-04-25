/**
 * Tests for `ApiHttpError` propagation.
 *
 * The bulk-generate loop in MeditationContext distinguishes "auth"
 * vs. "entitlement" vs. per-item failures by reading `status` and
 * `code` off the thrown error. If api.ts ever silently goes back to
 * throwing a plain `Error` (where status is unrecoverable from the
 * localised message), the bulk loop will mis-classify failures and
 * the user-facing CTAs will regress. These tests lock in the typed
 * contract so that can't happen unnoticed.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

// Must be set BEFORE importing api.ts — `BASE_URL` is computed at module
// load from `process.env.EXPO_PUBLIC_DOMAIN`. Without this the api
// helpers throw a "misconfigured build" error before the mocked fetch
// is ever called.
process.env.EXPO_PUBLIC_DOMAIN = "test.example.com";

const apiModule = await import("./api");
const {
  apiFetchUserAudio,
  apiGenerateAudio,
  apiListUserAudio,
  ApiHttpError,
  isApiHttpError,
} = apiModule;

const TOKEN = "test-token";
const MED_ID = "scripture";

function mockFetchOnce(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
      ),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("apiGenerateAudio error classification", () => {
  it("throws an ApiHttpError with status=401 + code=unauthorized when the session is dead", async () => {
    mockFetchOnce(401, {
      error: "unauthorized",
      message: "Invalid or expired session",
    });

    await expect(apiGenerateAudio(TOKEN, MED_ID)).rejects.toMatchObject({
      name: "ApiHttpError",
      status: 401,
      code: "unauthorized",
    });
  });

  it("throws status=403 + code=premium_required when entitlement isn't recognised", async () => {
    mockFetchOnce(403, {
      error: "premium_required",
      message: "This meditation is part of Premium.",
    });

    let caught: unknown = null;
    try {
      await apiGenerateAudio(TOKEN, MED_ID);
    } catch (err) {
      caught = err;
    }
    expect(isApiHttpError(caught)).toBe(true);
    if (isApiHttpError(caught)) {
      expect(caught.status).toBe(403);
      expect(caught.code).toBe("premium_required");
    }
  });

  it("falls back to generic message + null code on a 500 with no body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Promise.resolve(
          new Response("", {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
        ),
      ),
    );

    await expect(apiGenerateAudio(TOKEN, MED_ID)).rejects.toMatchObject({
      name: "ApiHttpError",
      status: 500,
      code: null,
      message: "Audio generation failed",
    });
  });
});

describe("apiListUserAudio + apiFetchUserAudio error classification", () => {
  it("apiListUserAudio surfaces a 401 as ApiHttpError", async () => {
    mockFetchOnce(401, { error: "unauthorized", message: "no session" });
    await expect(apiListUserAudio(TOKEN)).rejects.toBeInstanceOf(
      ApiHttpError,
    );
  });

  it("apiFetchUserAudio surfaces a 404 as ApiHttpError so callers can fall back", async () => {
    mockFetchOnce(404, { error: "not_found", message: "no asset" });
    await expect(apiFetchUserAudio(TOKEN, MED_ID)).rejects.toMatchObject({
      name: "ApiHttpError",
      status: 404,
      code: "not_found",
    });
  });
});
