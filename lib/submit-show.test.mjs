import { test } from "node:test";
import assert from "node:assert/strict";
import { validateSubmission, storeSubmission } from "./submit-show.js";

const NOW = Date.parse("2026-12-21T20:00:00Z");
const good = {
  artist: "Local Band", venue: "The Blooze", city: "Phoenix",
  state: "az", date: "2027-01-09", time: "20:00",
  link: "https://example.com/show", contact: "booker@example.org",
};

test("valid submission canonicalizes venue alias, pending-review", () => {
  const { submission, error } = validateSubmission(good, NOW);
  assert.equal(error, undefined);
  assert.equal(submission.venue, "The Blooze Bar");
  assert.equal(submission.state, "AZ");
  assert.equal(submission.status, "pending-review");
});

test("honeypot, bad date, bad link, missing contact refused", () => {
  assert.equal(validateSubmission({ ...good, website: "spam" }, NOW).honeypot, true);
  assert.match(validateSubmission({ ...good, date: "2020-01-01" }, NOW).error, /next year/);
  assert.match(validateSubmission({ ...good, link: "http://x.com" }, NOW).error, /https/);
  assert.match(validateSubmission({ ...good, contact: "nope" }, NOW).error, /contact/);
  assert.match(validateSubmission({ ...good, artist: "<b>x</b>" }, NOW).error, /artist/);
});

test("storeSubmission pushes + trims, never publishes", async () => {
  const cmds = [];
  const fetchImpl = async (url, init) => {
    cmds.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({ result: 1 }) };
  };
  const { submission } = validateSubmission(good, NOW);
  await storeSubmission({ url: "https://store", token: "t" }, submission, fetchImpl);
  assert.equal(cmds[0][0], "LPUSH");
  assert.equal(cmds[1][0], "LTRIM");
  assert.equal(JSON.parse(cmds[0][2]).status, "pending-review");
});
