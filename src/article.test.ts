import { test, expect, describe, beforeEach, afterEach, mock } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { processTweet } from "./markdown";
import type { TweetData } from "@steipete/bird";

const originalFetch = globalThis.fetch;
const redirects = new Map([
  ["https://t.co/article-root", "https://x.com/i/article/100"],
  ["https://t.co/article-quote", "https://x.com/i/article/200"],
]);
const tweet = (id: string, text: string, quotedTweet?: TweetData): TweetData => ({
  id, text, author: { username: "author", name: "Author" }, quotedTweet,
});

describe("Article Detection", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "birdmarks-article-test-"));
    // Fixed public fixtures, with no private tests.json or real HTTP requests.
    globalThis.fetch = mock(async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      const target = redirects.get(url) ?? url;
      if (![...redirects.values()].includes(target)) throw new Error("Unexpected test URL");
      const response = new Response("<html><title>Test article</title></html>");
      Object.defineProperty(response, "url", { value: target });
      return response;
    }) as unknown as typeof fetch;
  });
  afterEach(async () => {
    globalThis.fetch = originalFetch;
    await rm(directory, { recursive: true, force: true });
  });

  test("processTweet detects article links in tweets", async () => {
    const processed = await processTweet(tweet("1", "Read https://t.co/article-root"), directory);
    expect(processed.linkedArticleIds).toEqual(["100"]);
    expect(processed.processedText).toContain("https://x.com/i/article/100");
  });

  test("article links from quoted tweets are detected", async () => {
    const processed = await processTweet(tweet("1", "Root post", tweet("2", "Read https://t.co/article-quote")), directory);
    expect(processed.processedQuotedTweet?.linkedArticleIds).toEqual(["200"]);
    expect(processed.linkedArticleIds).toEqual(["200"]);
  });
});
