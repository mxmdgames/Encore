import test from "node:test"; import assert from "node:assert";
import { handleOut } from "./out-click.js";
const req=(q,h={})=>({request:new Request(`https://encoreroo.com/api/not-found?${q}`,{headers:h}),env:{}});
test("valid redirect strips query",async()=>{const r=await handleOut(req("out_seller=stubhub&out_surface=detail&u="+encodeURIComponent("https://www.stubhub.com/e/1?x=1")));assert.equal(r.status,302);assert.equal(r.headers.get("location"),"https://www.stubhub.com/e/1");});
test("open redirect rejected",async()=>{for(const u of ["https://evil.com/","http://www.stubhub.com/","https://www.songkick.com/x"]) {const r=await handleOut(req("out_seller=stubhub&out_surface=detail&u="+encodeURIComponent(u)));assert.equal(r.status,400);}});
test("bad surface rejected",async()=>{const r=await handleOut(req("out_seller=stubhub&out_surface=x&u="+encodeURIComponent("https://www.stubhub.com/")));assert.equal(r.status,400);});
