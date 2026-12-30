import {expect,test} from "bun:test";
import {readFileSync} from "node:fs";
import {botColors,botRequest,roleOf} from "./bot-form.js";

const form=(change={})=>({label:"비서",role:"",agent:"claude",model:"",workdir:"",photo:"",...change});
const bot={name:"biseo",displayName:"비서",agent:"claude",model:"opus",effort:"medium",workdir:null,chats:{}};

test("a new bot needs only a name; everything else is sent when filled in",()=>{
  expect(botRequest(null,form(),"/me")).toEqual({args:["bot","create","비서","--agent=claude"],photo:null});
  expect(botRequest(null,form({label:" 비서 ",role:"-메일 정리",model:"sonnet",workdir:"~/Dev/a",photo:"~/b.PNG"}),"/me")).toEqual({
    args:["bot","create","비서","--role=-메일 정리","--agent=claude","--model=sonnet","--workdir=/me/Dev/a"],photo:"/me/b.PNG"});
  for(const bad of [{label:" "},{label:"--force"},{photo:"a.png"},{photo:"/a.jpg"}])
    expect(()=>botRequest(null,form(bad),"/me")).toThrow();
});
test("editing sends only what changed, and an emptied field clears it",()=>{
  expect(botRequest(bot,form({model:"opus"}),"/me").args).toBeNull();
  expect(botRequest({...bot,role:"메일",workdir:"/w"},form({model:"opus"}),"/me").args).toEqual(["bot","edit","biseo","--role=","--workdir="]);
  expect(botRequest(bot,form({agent:"codex"}),"/me").args).toEqual(["bot","edit","biseo","--agent=codex"]);
  expect(()=>botRequest(bot,form(),"/me")).toThrow("모델");
  expect(botRequest({...bot,effort:"max",delivery:"inbox"},form({agent:"codex"}),"/me").args.slice(-2)).toEqual(["--effort=medium","--delivery=push"]);
});
test("saving creates then starts by the id deep chose, and moves this Mac's note to the bot",async()=>{
  const source=readFileSync(new URL("./main.js",import.meta.url),"utf8");
  const method=source.slice(source.indexOf("  async saveBot(cx)"),source.indexOf("  async savePhoto("));
  const notes=new Map([["biseo","옛 메모"]]), calls=[];
  const purpose=(_c,n)=>notes.get(n)||"", savePurpose=(_c,n,v)=>notes.set(n,v);
  const make=Function("botRequest","purpose","savePurpose","home","botLabel","return {"+method+"}");
  const field=v=>({value:()=>v});
  const side=Object.assign(make(botRequest,purpose,savePurpose,()=>"/me",b=>b.displayName),{cfg:{},bots:[],adding:"claude",editing:null,
    botName:field("비서"),botPurpose:field("메일"),botModel:field(""),botFolder:field(""),botPhoto:field(""),
    load(){},toggleAdd(){this.adding=this.editing=null;},hb(){throw Error("거절");}});
  const cx={notify(){}};
  await side.saveBot(cx);
  expect(side.error).toContain("거절");
  expect(side.adding).toBe("claude");
  side.hb=async args=>{calls.push(args); return {name:"biseo",restart_needed:false};};
  await side.saveBot(cx);
  expect(side.error).toBeNull();
  expect(calls).toEqual([["bot","create","비서","--role=메일","--agent=claude"],["bot","up","biseo"]]);
  for(const existing of [{name:"x",displayName:"비서"},{name:"비서",displayName:"y"}]) {
    Object.assign(side,{adding:"claude",bots:[existing]});
    await side.saveBot(cx);
    expect(side.error).toContain("이미 있어요");
  }
  expect(calls).toHaveLength(2);
  side.bots=[bot];
  Object.assign(side,{adding:"claude",editing:bot,botModel:field("opus")});
  await side.saveBot(cx);
  expect(calls.at(-1)).toEqual(["bot","edit","biseo","--role=메일"]);
  expect(notes.get("biseo")).toBe("");
});
test("a bot's own role wins over the old note, and its color never depends on config",()=>{
  expect(roleOf({},{name:"a",role:"일"})).toBe("일");
  expect(botColors({colors:{a:["#1","#2"]}},"a")).toEqual(["#1","#2"]);
  expect(botColors({},"b")).toEqual(botColors({},"b"));
  expect(botColors({},"b")[0]).toMatch(/^#[0-9A-F]{6}$/);
});
