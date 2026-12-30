import { expect,test } from "bun:test";
import { orderedBots,dropPosition } from "./bot-order.js";
import { botRows } from "./bot-status.js";

const bots=[{name:"news",automationBot:true},{name:"a"},{name:"b"},{name:"new"}];
test("saved order, new bots and drag targets keep automation last",()=>{
  const sorted=orderedBots(bots,["news","b","a"]);
  expect(sorted.map(b=>b.name)).toEqual(["b","a","new","news"]);
  expect(orderedBots(bots,null).at(-1).name).toBe("news");
  expect(dropPosition(sorted,4)).toBe(3);
  expect(dropPosition(sorted,1)).toBe(1);
  expect(bots[0].name).toBe("news");
});
test("automation follows the flag even with no schedules or a different name",()=>{
  const list=[{name:"cron",automationBot:true,chats:{}},{name:"news",automationBot:false,chats:{}}];
  expect(orderedBots(list,[]).at(-1).name).toBe("cron");
  const rows=botRows(list,[],[],{},id=>id,[],[],"/bots");
  expect(rows.get("cron").auto.enabled).toHaveLength(0);
  expect(rows.get("news").auto).toBeNull();
  expect(orderedBots([{name:"news"},{name:"b"}],[])[1].name).toBe("b");
});
