import { beforeEach, afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import type { TweetData } from "@steipete/bird";
import type { BirdmarksTwitterClient } from "./folders-client";
import type { ExporterConfig } from "./types";
import { exportBookmarks } from "./exporter";
import { loadState, saveState } from "./state";
import { parseFrontmatter } from "./markdown";

const tweet = (id: string): TweetData => ({
  id, text: `Post ${id}`, author: { username: "author", name: "Author" },
  createdAt: "2026-11-29T00:00:00.000Z", lang: "ja",
  bookmarkedAt: "2026-11-29T05:45:12.345Z", isTranslatable: true,
});
const page = (ids: string[], nextCursor?: string) => ({ success: true as const, tweets: ids.map(tweet), nextCursor });

function clientFor(fetchPage: (cursor?: string) => ReturnType<typeof page>) {
  const requests: Array<string | undefined> = [];
  const client = {
    async getAllBookmarks(options?: { cursor?: string }) {
      requests.push(options?.cursor);
      return fetchPage(options?.cursor);
    },
    async getThread() { return { success: true, tweets: [] }; },
  } as unknown as BirdmarksTwitterClient;
  return { client, requests };
}

describe("new-first pagination", () => {
  let directory: string;
  let config: ExporterConfig;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "birdmarks-exporter-"));
    config = { outputDir: directory, quoteDepth: 1, includeReplies: false, fetchNewFirst: true, maxPages: 1 };
    await saveState(directory, { nextCursor: "old-page", currentPage: 10, currentRunFirstExported: "999", newPhaseCursor: "interrupted-new" });
  });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  test("-N --max-pages 1 fetches the head and saves exact metadata", async () => {
    const { client, requests } = clientFor(() => page(["101"], "head-next"));
    const result = await exportBookmarks(client, config);
    expect(requests).toEqual([undefined]);
    expect(result.exported).toBe(1);
    const state = await loadState(directory);
    expect(state.nextCursor).toBe("old-page");
    expect(state.newPhaseCursor).toBe("head-next");
    const md = await Bun.file(join(directory, "2026-11-29-author-101.md")).text();
    expect(parseFrontmatter(md).frontmatter).toMatchObject({ lang: "ja", bookmarked_at: "2026-11-29T05:45:12.345Z" });
    expect(md).not.toContain("isTranslatable");
  });

  test("the anchor on the last allowed new page never fetches an old page", async () => {
    const { client, requests } = clientFor(() => page(["101", "999"], "head-next"));
    await exportBookmarks(client, config);
    expect(requests).toEqual([undefined]);
    expect((await loadState(directory)).nextCursor).toBe("old-page");
  });

  test("new and old phases share the page limit", async () => {
    const { client, requests } = clientFor(cursor => cursor === undefined
      ? page(["101", "999"], "head-next") : page(["201"], "old-next"));
    const result = await exportBookmarks(client, { ...config, maxPages: 2 });
    expect(requests).toEqual([undefined, "old-page"]);
    expect(result.exported).toBe(2);
    expect((await loadState(directory)).nextCursor).toBe("old-next");
  });

  test("two new pages consume a two-page limit without starting old work", async () => {
    const { client, requests } = clientFor(cursor => cursor === undefined
      ? page(["101"], "head-next") : page(["102"], "head-third"));
    const result = await exportBookmarks(client, { ...config, maxPages: 2 });
    expect(requests).toEqual([undefined, "head-next"]);
    expect(result.exported).toBe(2);
    expect((await loadState(directory)).nextCursor).toBe("old-page");
  }, 10_000);

  test("without -N, ordinary pagination still resumes the old cursor", async () => {
    const { client, requests } = clientFor(() => page(["201"], "old-next"));
    await exportBookmarks(client, { ...config, fetchNewFirst: false });
    expect(requests).toEqual(["old-page"]);
  });

  test("--only-new retains its saved-cursor behavior unless -N is present", async () => {
    const resumed = clientFor(() => page(["101"], "head-next"));
    await exportBookmarks(resumed.client, { ...config, fetchNewFirst: false, onlyNew: true });
    expect(resumed.requests).toEqual(["interrupted-new"]);
    const latest = clientFor(() => page(["102"], "head-next"));
    await exportBookmarks(latest.client, { ...config, onlyNew: true });
    expect(latest.requests).toEqual([undefined]);
  });

  test("-N starts from the head again after an interrupted new phase", async () => {
    const interrupted = clientFor(cursor => {
      if (cursor) throw new Error("HTTP 429");
      return page(["101"], "head-next");
    });
    const result = await exportBookmarks(interrupted.client, { ...config, maxPages: 2 });
    expect(result.rateLimited).toBe(true);
    expect((await loadState(directory)).newPhaseCursor).toBe("head-next");
    const retry = clientFor(() => page(["102"], "new-head-next"));
    await exportBookmarks(retry.client, config);
    expect(retry.requests).toEqual([undefined]);
    expect((await loadState(directory)).nextCursor).toBe("old-page");
  }, 10_000);

  test("an empty old page with a cursor cannot bypass the shared limit", async () => {
    const { client, requests } = clientFor(() => page([], "old-next"));
    await exportBookmarks(client, { ...config, fetchNewFirst: false });
    expect(requests).toEqual(["old-page"]);
    expect((await loadState(directory)).nextCursor).toBe("old-next");
  });

  test("-N starts at the head even when only a new-phase cursor exists", async () => {
    await saveState(directory, { newPhaseCursor: "interrupted-new", previousFirstExported: "999" });
    const { client, requests } = clientFor(() => page(["101"], "head-next"));
    await exportBookmarks(client, config);
    expect(requests).toEqual([undefined]);
  });
});
