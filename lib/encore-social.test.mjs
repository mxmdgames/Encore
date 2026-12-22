import { test } from "node:test";
import assert from "node:assert/strict";
import { SOCIAL_LINKS, SOCIAL_SAME_AS } from "./encore-social.js";
import { readFileSync } from "node:fs";
test("social links canonical, no tiktok until verified", () => {
  assert.deepEqual(SOCIAL_SAME_AS, [
    "https://www.instagram.com/encoreroo/",
    "https://www.facebook.com/profile.php?id=61597863212354",
    "https://www.youtube.com/@encoreroo"]);
  assert.equal(SOCIAL_LINKS.some(l=>l.id==="tiktok"), false);
  for (const f of ["index.html","public/privacy.html","public/terms.html","public/disclosure.html","public/submit.html"]) {
    const t=readFileSync(new URL("../"+f, import.meta.url),"utf8");
    for (const href of SOCIAL_SAME_AS) assert.ok(t.includes(href), f+" "+href);
    assert.ok(!t.includes("tiktok.com/@encoreroo"), f);
  }
  const email=readFileSync(new URL("./email-templates.js", import.meta.url),"utf8");
  for (const href of SOCIAL_SAME_AS) assert.ok(email.includes(href), href);
});
