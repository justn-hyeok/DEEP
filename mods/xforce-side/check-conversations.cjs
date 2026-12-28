const assert = require("node:assert/strict");
const {openConversation,conversationLabel} = require("./conversations.js");

async function check() {
  const id = "00000000-0000-4000-a000-000000000001";
  const row = {id,terminal:"t7",turns:2,unread:1,state:"done"};
  const bot = {name:"qa",home:"/bots/qa",conversations:[row]};
  const side = {cfg:{home:"/bots",hb_bin:"/bin/deep"},term:x=>x,
    hb:async args => args[0] === "bot" ? [bot] : {id}};
  const actions = [], launches = [];
  const api = {run:(name,args)=>actions.push([name,args]),agents:()=>[{address:"t7"}],
    hc:async args=>{launches.push(args); return {code:0,stdout:'{"address":"t8"}'};}};
  assert.equal(conversationLabel(row),"✉ 1 · 00000000 · 2턴 · 응답 완료");
  await openConversation(side,"qa",id,api);
  assert.deepEqual(actions.pop(),["agent.focus",{terminal:"t7"}]);
  api.agents=()=>[];
  await openConversation(side,"qa",id,api);
  assert.deepEqual(actions.pop(),["terminal.keep",{terminal:"t7"}]);
  assert.equal(launches.length,0);
  await assert.rejects(openConversation(side,"qa","missing",api));
  row.terminal=null;
  row.state="detached";
  for(const target of [id,null]) {
    await openConversation(side,"qa",target,api);
    assert.deepEqual(launches.pop().slice(-3),["/bin/deep","talk",id]);
    assert.deepEqual(actions.pop(),["terminal.keep",{terminal:"t8",place:"tab"}]);
  }
  console.log("conversation checks passed");
}
check().catch(e=>{console.error(e);process.exitCode=1;});
