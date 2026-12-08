import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearSessionUserCache,
  fetchSessionValidationUserCached,
  invalidateSessionUserCache,
  SESSION_REVALIDATION_INTERVAL_MS,
  type SessionValidationUser,
} from "@/lib/session-validation";

const sampleUser: SessionValidationUser = {
  id: "11111111-1111-4111-8111-111111111111",
  isActive: true,
  tokenVersion: 1,
  role: "EDITOR",
  name: "Juan",
  mustChangePassword: false,
};

describe("fetchSessionValidationUserCached()", () => {
  beforeEach(() => {
    clearSessionUserCache();
  });

  it("caches user lookup within TTL and deduplicates concurrent fetches", async () => {
    const loader = vi.fn(async () => sampleUser);

    const [a, b] = await Promise.all([
      fetchSessionValidationUserCached(sampleUser.id, loader),
      fetchSessionValidationUserCached(sampleUser.id, loader),
    ]);

    expect(a).toEqual(sampleUser);
    expect(b).toEqual(sampleUser);
    expect(loader).toHaveBeenCalledTimes(1);

    const c = await fetchSessionValidationUserCached(sampleUser.id, loader);
    expect(c).toEqual(sampleUser);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("invalidates immediately on invalidateSessionUserCache()", async () => {
    const loader = vi
      .fn<() => Promise<SessionValidationUser | null>>()
      .mockResolvedValueOnce(sampleUser)
      .mockResolvedValueOnce({ ...sampleUser, isActive: false, tokenVersion: 2 });

    const first = await fetchSessionValidationUserCached(sampleUser.id, loader);
    expect(first?.isActive).toBe(true);

    invalidateSessionUserCache(sampleUser.id);

    const second = await fetchSessionValidationUserCached(sampleUser.id, loader);
    expect(second?.isActive).toBe(false);
    expect(second?.tokenVersion).toBe(2);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("bypasses cache on forceRefresh and re-fetches after TTL expires", async () => {
    const loader = vi.fn(async () => sampleUser);

    await fetchSessionValidationUserCached(sampleUser.id, loader);
    expect(loader).toHaveBeenCalledTimes(1);

    await fetchSessionValidationUserCached(sampleUser.id, loader, {
      forceRefresh: true,
    });
    expect(loader).toHaveBeenCalledTimes(2);

    await fetchSessionValidationUserCached(sampleUser.id, loader, {
      now: Date.now() + SESSION_REVALIDATION_INTERVAL_MS + 1000,
    });
    expect(loader).toHaveBeenCalledTimes(3);
  });
});
