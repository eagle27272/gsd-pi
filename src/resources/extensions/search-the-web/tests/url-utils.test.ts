import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  setFetchAllowedUrls,
  getFetchAllowedUrls,
  isBlockedUrl,
  normalizeQuery,
  toDedupeKey,
  extractDomain,
  detectFreshness,
  detectDomainHints,
} from "../url-utils.ts";

describe("search-the-web url-utils", () => {
  afterEach(() => {
    setFetchAllowedUrls([]);
  });

  test("blocks localhost and private networks", () => {
    assert.equal(isBlockedUrl("http://localhost/path"), true);
    assert.equal(isBlockedUrl("http://127.0.0.1/path"), true);
    assert.equal(isBlockedUrl("http://192.168.1.1/path"), true);
    assert.equal(isBlockedUrl("http://10.0.0.5/path"), true);
  });

  test("blocks IPv6 loopback, private and link-local literals", () => {
    assert.equal(isBlockedUrl("http://[::1]/"), true);
    assert.equal(isBlockedUrl("http://[::]/"), true);
    assert.equal(isBlockedUrl("http://[fd00::1]/"), true);
    assert.equal(isBlockedUrl("http://[fc00::1]/"), true);
    assert.equal(isBlockedUrl("http://[fe80::1]/"), true);
  });

  test("blocks IPv4-mapped IPv6 literals that point at private IPv4 addresses", () => {
    assert.equal(isBlockedUrl("http://[::ffff:127.0.0.1]/"), true);
    assert.equal(isBlockedUrl("http://[::ffff:7f00:1]/"), true);
    assert.equal(isBlockedUrl("http://[::ffff:169.254.169.254]/"), true);
    assert.equal(isBlockedUrl("http://[::ffff:10.0.0.5]/"), true);
  });

  test("allows public IPv6 literals and IPv4-mapped public addresses", () => {
    assert.equal(isBlockedUrl("http://[2606:4700:4700::1111]/"), false);
    assert.equal(isBlockedUrl("http://[::ffff:8.8.8.8]/"), false);
  });

  test("does not block public hostnames that merely start with fd or fc", () => {
    assert.equal(isBlockedUrl("https://fda.gov/"), false);
    assert.equal(isBlockedUrl("https://fdic.gov/"), false);
    assert.equal(isBlockedUrl("https://fc00.example.com/"), false);
  });

  test("allows public https URLs", () => {
    assert.equal(isBlockedUrl("https://example.com/docs"), false);
  });

  test("honors fetch allowlist hostnames", () => {
    setFetchAllowedUrls(["localhost"]);
    assert.deepEqual(getFetchAllowedUrls(), ["localhost"]);
    assert.equal(isBlockedUrl("http://localhost:8080/path"), false);
  });

  test("normalizeQuery trims, lowercases, and collapses whitespace", () => {
    assert.equal(normalizeQuery("  Hello   World  "), "hello world");
  });

  test("toDedupeKey strips tracking params and normalizes hostname", () => {
    const key = toDedupeKey("https://Example.com/page?utm_source=x&b=2&a=1#frag");
    assert.ok(key);
    assert.match(key!, /example\.com/);
    assert.doesNotMatch(key!, /utm_source/);
  });

  test("extractDomain removes www prefix", () => {
    assert.equal(extractDomain("https://www.python.org/doc"), "python.org");
  });

  test("detectFreshness finds recency keywords", () => {
    assert.equal(detectFreshness("latest release notes"), "pm");
    assert.equal(detectFreshness("timeless architecture"), null);
  });

  test("detectDomainHints parses site: operator", () => {
    assert.deepEqual(detectDomainHints("site:docs.example.com widgets"), ["docs.example.com"]);
  });
});
