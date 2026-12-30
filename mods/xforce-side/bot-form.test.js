import {expect,test} from "bun:test";
import {BotForm,botColors,botRequest,roleOf} from "./bot-form.js";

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
const setup=(was,hb,bots=[])=>{
  const notes=[], photos=[], seen=[];
  const f=new BotForm({bot:was,bots},{hb,home:"/me",copyPhoto:async(...a)=>photos.push(a),dropNote:n=>notes.push(n),changed(){seen.push(f.busy);}});
  return {f,notes,photos,seen};
};
test("a new bot is made, then started by the id deep chose",async()=>{
  const calls=[], {f,photos,seen}=setup(null,async args=>{calls.push(args); return {name:"biseo",displayName:"비서"};});
  expect(await f.save(form({role:"메일",photo:"/a.png"}))).toBe(true);
  expect(calls).toEqual([["bot","create","비서","--role=메일","--agent=claude"],["bot","up","biseo"]]);
  expect(photos).toEqual([["biseo","/a.png"]]);
  expect(seen).toEqual(["만드는 중…","켜는 중…",null]);
});
test("a name in use never reaches deep, and a failed start does not make a second bot",async()=>{
  const calls=[], hb=async args=>{calls.push(args); if(args[1]==="up") throw Error("막힘"); return {...bot,role:""};};
  for(const other of [{name:"x",displayName:"비서"},{name:"비서"}]) {
    const {f}=setup(null,hb,[other]);
    expect(await f.save(form())).toBe(false);
    expect(f.error).toContain("이미 있어요");
  }
  expect(calls).toEqual([]);
  const {f}=setup(null,hb,[]);
  expect(await f.save(form())).toBe(false);
  expect(f.error).toBe("봇은 만들었지만 켜지 못했어요 · 막힘");
  expect(await f.save(form({model:"opus",role:"메일"}))).toBe(true);
  expect(calls.at(-1)).toEqual(["bot","edit","biseo","--role=메일"]);
});
test("saving a running bot offers a restart, and removing asks once",async()=>{
  const calls=[], {f,notes}=setup(bot,async args=>{calls.push(args); return {...bot,restart_needed:true};},[bot]);
  expect(await f.save(form({model:"sonnet"}))).toBe(false);
  expect(f.saved).toBe(true);
  expect(notes).toEqual(["biseo"]);
  expect(await f.restart()).toBe(true);
  expect(await f.remove()).toBe(false);
  expect(calls).toHaveLength(2);
  expect(await f.remove()).toBe(true);
  expect(calls.slice(1)).toEqual([["bot","restart","biseo"],["bot","remove","biseo","--force"]]);
});
test("a bot's own role wins over the old note, and its color never depends on config",()=>{
  expect(roleOf({},{name:"a",role:"일"})).toBe("일");
  expect(botColors({colors:{a:["#1","#2"]}},"a")).toEqual(["#1","#2"]);
  expect(botColors({},"b")).toEqual(botColors({},"b"));
  expect(botColors({},"b")[0]).toMatch(/^#[0-9A-F]{6}$/);
});
