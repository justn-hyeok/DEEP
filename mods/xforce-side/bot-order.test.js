import { expect,test } from "bun:test";
import { orderedBots,dropPosition } from "./bot-order.js";
import { botRows } from "./bot-status.js";

const bots=[{name:"avistar",automationBot:true},{name:"a"},{name:"b"},{name:"new"}];
test("saved order, new bots and drag targets keep automation last",()=>{
  const sorted=orderedBots(bots,["avistar","b","a"]);
  expect(sorted.map(b=>b.name)).toEqual(["b","a","new","avistar"]);
  expect(orderedBots(bots,null).at(-1).name).toBe("avistar");
  expect(dropPosition(sorted,4)).toBe(3);
  expect(dropPosition(sorted,1)).toBe(1);
  expect(bots[0].name).toBe("avistar");
});
test("automation follows the flag even with no schedules or a different name",()=>{
  const list=[{name:"cron",automationBot:true,chats:{}},{name:"avistar",automationBot:false,chats:{}}];
  expect(orderedBots(list,[]).at(-1).name).toBe("cron");
  const rows=botRows(list,[],[],{},id=>id,[],[],"/bots");
  expect(rows.get("cron").auto.enabled).toHaveLength(0);
  expect(rows.get("avistar").auto).toBeNull();
  expect(orderedBots([{name:"avistar"},{name:"b"}],[])[1].name).toBe("avistar");
});
