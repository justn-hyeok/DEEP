import {expect,test} from "bun:test";
import {coalesce,sidebarData} from "./sidebar-data.js";

test("new local CLI loads all six sections once; old versions fall back", async()=>{
  const cfg={hb_bin:"deep"}, calls=[];
  const query=async args=>{calls.push(args);return {transfers:[]}};
  await sidebarData(cfg,query);
  expect(calls).toEqual([["ui-batch"]]);
  calls.length=0;
  await sidebarData(cfg,async args=>{
    if(args[0]==="ui-batch") throw Error("invalid choice: 'ui-batch'");
    return query(args);
  });
  expect(calls).toHaveLength(6);
  await expect(sidebarData(cfg,async()=>{throw Error("ledger error")})).rejects.toThrow("ledger error");
});

test("a burst of refreshes preserves only the latest follow-up", async()=>{
  const order=[];
  const load=coalesce(async id=>{order.push(id);await Promise.resolve();order.push(-id)});
  await Promise.all([load(1),load(2),load(3)]);
  await load(4);
  expect(order).toEqual([1,-1,3,-3,4,-4]);
});

test("office-backed sidebar loads the same batch, including transfers",async()=>{
  const calls=[];
  const batch={bots:[],transfers:[{id:"x"}]};
  expect(await sidebarData({machine:"office",hb_bin:"deep"},async args=>{
    calls.push(args);
    return batch;
  })).toEqual(batch);
  expect(calls).toEqual([["ui-batch"]]);
});
