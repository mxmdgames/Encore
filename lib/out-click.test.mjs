import test from "node:test"; import assert from "node:assert";
import { handleOut } from "./out-click.js";
const req=(q,h={})=>({request:new Request(`https://encoreroo.com/api/not-found?${q}`,{headers:h}),env:{}});
test("valid redirect strips query",async()=>{const r=await handleOut(req("out_seller=stubhub&out_surface=detail&u="+encodeURIComponent("https://www.stubhub.com/e/1?x=1")));assert.equal(r.status,302);assert.equal(r.headers.get("location"),"https://www.stubhub.com/e/1");});
test("open redirect rejected",async()=>{for(const u of ["https://evil.com/","http://www.stubhub.com/","https://www.songkick.com/x"]) {const r=await handleOut(req("out_seller=stubhub&out_surface=detail&u="+encodeURIComponent(u)));assert.equal(r.status,400);}});
test("bad surface rejected",async()=>{const r=await handleOut(req("out_seller=stubhub&out_surface=x&u="+encodeURIComponent("https://www.stubhub.com/")));assert.equal(r.status,400);});
test("source bucket counted for humans, never bots, junk dropped", async () => {
  const cmds = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    cmds.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ result: 1 }) };
  };
  const env = { UPSTASH_REDIS_REST_URL: "https://fake", UPSTASH_REDIS_REST_TOKEN: "t" };
  const u = encodeURIComponent("https://www.stubhub.com/e/1");
  try {
    await handleOut({ request: new Request(
      `https://encoreroo.com/api/not-found?out_seller=stubhub&out_surface=detail&s=youtube&u=${u}`), env });
    await handleOut({ request: new Request(
      `https://encoreroo.com/api/not-found?out_seller=stubhub&out_surface=email&u=${u}`), env });
    await handleOut({ request: new Request(
      `https://encoreroo.com/api/not-found?out_seller=stubhub&out_surface=detail&s=evil&u=${u}`,
      { headers: { "user-agent": "Googlebot" } }), env });
  } finally { globalThis.fetch = realFetch; }
  const fields = cmds.filter((c) => c[0] === "HINCRBY").map((c) => c[2]);
  assert.ok(fields.includes("clicks_src_youtube"));
  assert.ok(fields.includes("clicks_src_email")); // email surface, no param
  assert.ok(fields.includes("clicks_stubhub_detail_bot"));
  assert.ok(!fields.some((f) => f.includes("evil")));
  assert.equal(fields.filter((f) => f.startsWith("clicks_src_")).length, 2);
});
