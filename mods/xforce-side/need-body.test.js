import {expect,test} from "bun:test";
import {loadNeedBody} from "./need-body.js";

test("question details select the exact message even in a reply chain", async () => {
  const cache=new Map();
  await loadNeedBody(cache,{kind:"question",id:"m2"},async args=>{
    expect(args).toEqual(["thread","m2"]);
    return [{id:"m1",body:"parent"},{id:"m2",body:"question"}];
  });
  expect(cache.get("m2")).toBe("question");
});

test("retry failed requests but cache empty gate text and coalesce in-flight requests",async()=>{
  const cache=new Map(), item={kind:"gate",id:"g1"};
  let count=0;
  const query=async args=>{
    count++;
    expect(args).toEqual(["gate","show","g1"]);
    if (count===1) throw new Error("offline");
    return {body:""};
  };
  const load=()=>loadNeedBody(cache,item,query);
  await load();
  expect(cache.has(item.id)).toBe(false);
  await Promise.all([load(),load()]);
  await load();
  expect(count).toBe(2);
  expect(cache.get(item.id)).toBe("");
});
