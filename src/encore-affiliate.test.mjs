import { test } from "node:test";
import assert from "node:assert/strict";
import { affiliateHref, anyAffiliate } from "./encore-affiliate.js";
test("no config = plain link, not paid", () => {
  assert.deepEqual(affiliateHref("https://www.stubhub.com/e/1", "StubHub", {}),
    { href: "https://www.stubhub.com/e/1", paid: false });
  assert.equal(anyAffiliate({}), false);
});
test("template wraps encoded canonical url", () => {
  const cfg = { StubHub: "https://track.example/c?u={url}" };
  const r = affiliateHref("https://www.stubhub.com/e/1?a=b", "StubHub", cfg);
  assert.equal(r.paid, true);
  assert.equal(r.href, "https://track.example/c?u=" + encodeURIComponent("https://www.stubhub.com/e/1?a=b"));
  assert.equal(anyAffiliate(cfg), true);
});
test("unknown seller / bad template / bad url pass through", () => {
  assert.equal(affiliateHref("https://x.example/", "Nope", { StubHub: "https://t.example/{url}" }).paid, false);
  assert.equal(affiliateHref("https://x.example/", "StubHub", { StubHub: "https://t.example/nope" }).paid, false);
  assert.equal(affiliateHref("javascript:alert(1)", "StubHub", { StubHub: "https://t.example/{url}" }).paid, false);
});
