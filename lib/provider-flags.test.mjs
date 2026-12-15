// node --test lib/provider-flags.test.mjs (no network)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  providerFlags, flagsFingerprint, normalizeFlags, isFingerprint, ALL_PROVIDERS_OFF,
} from "./provider-flags.js";

const VARS = [
  ["itunes", "ENCORE_ENABLE_ITUNES_PREVIEWS"],
  ["deezer", "ENCORE_ENABLE_DEEZER_PREVIEWS"],
  ["soundcloud", "ENCORE_ENABLE_SOUNDCLOUD_SCRAPE"],
  ["bandcamp", "ENCORE_ENABLE_BANDCAMP_SCRAPE"],
];

test("strict parse: only exact \"true\" turns a provider on", () => {
  for (const [key, varName] of VARS) {
    assert.equal(providerFlags({ [varName]: "true" })[key], true, varName);
    for (const bad of ["false", "TRUE", "True", "1", "yes", " true", "true ", "", undefined, null, true, 1]) {
      assert.equal(providerFlags({ [varName]: bad })[key], false, `${varName}=${String(bad)}`);
    }
  }
});

test("unset env / no env = all off (fail closed)", () => {
  assert.deepEqual(providerFlags({}), { ...ALL_PROVIDERS_OFF });
  assert.deepEqual(providerFlags(undefined), { ...ALL_PROVIDERS_OFF });
  assert.deepEqual(providerFlags(null), { ...ALL_PROVIDERS_OFF });
});

test("one flag on does not leak into the others", () => {
  assert.deepEqual(
    providerFlags({ ENCORE_ENABLE_DEEZER_PREVIEWS: "true" }),
    { itunes: false, deezer: true, soundcloud: false, bandcamp: false },
  );
});

test("fingerprint format: all-off and each single-on", () => {
  assert.equal(flagsFingerprint(ALL_PROVIDERS_OFF), "i0d0s0b0");
  assert.equal(flagsFingerprint({ itunes: true }), "i1d0s0b0");
  assert.equal(flagsFingerprint({ deezer: true }), "i0d1s0b0");
  assert.equal(flagsFingerprint({ soundcloud: true }), "i0d0s1b0");
  assert.equal(flagsFingerprint({ bandcamp: true }), "i0d0s0b1");
  assert.equal(flagsFingerprint({ itunes: true, deezer: true, soundcloud: true, bandcamp: true }), "i1d1s1b1");
  assert.equal(flagsFingerprint(undefined), "i0d0s0b0");
});

test("normalizeFlags: partial/garbage fails closed", () => {
  assert.deepEqual(normalizeFlags(undefined), { ...ALL_PROVIDERS_OFF });
  assert.deepEqual(normalizeFlags({ itunes: "true", deezer: 1 }), { ...ALL_PROVIDERS_OFF });
  assert.deepEqual(normalizeFlags({ itunes: true }), {
    itunes: true, deezer: false, soundcloud: false, bandcamp: false,
  });
});

test("isFingerprint accepts only the exact bucket format", () => {
  assert.equal(isFingerprint("i0d0s0b0"), true);
  assert.equal(isFingerprint("i1d0s0b0"), true);
  for (const bad of ["", "i0d0s0", "i2d0s0b0", "I0D0S0B0", "i0d0s0b0 ", null, undefined, 0]) {
    assert.equal(isFingerprint(bad), false, String(bad));
  }
});
