import {expect,test} from "bun:test";
import {purpose,savePurpose,validatePurpose} from "./purpose.js";
import {readFileSync} from "node:fs";

const fixture=()=>{
  const data=new Map();
  return {getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)};
};
test("purpose is optional, editable, bounded and scoped by host and workspace",()=>{
  const store=fixture(), cfg={home:"/bots"};
  expect(purpose(cfg,"a",store)).toBe("");
  savePurpose(cfg,"a"," 개인 개발 ",store);
  expect(purpose(cfg,"a",store)).toBe("개인 개발");
  expect(purpose({...cfg,machine:"home"},"a",store)).toBe("");
  expect(purpose({home:"/other"},"a",store)).toBe("");
  expect(purpose(cfg,"b",store)).toBe("");
  expect(()=>savePurpose(cfg,"a","a\nb",store)).toThrow();
  expect(()=>validatePurpose("가".repeat(101))).toThrow();
  savePurpose(cfg,"a","",store);
  expect(purpose(cfg,"a",store)).toBe("");
});
test("creation stores the purpose only after success, with no extra launch arguments",async()=>{
  const source=readFileSync(new URL("./main.js",import.meta.url),"utf8");
  const method=source.slice(source.indexOf("  async createBot(cx)"),source.indexOf("  addBotForm(t)"));
  const store=fixture(), calls=[];
  const form=Function("validatePurpose","savePurpose","return {"+method+"}")(validatePurpose,
    (cfg,name,value)=>savePurpose(cfg,name,value,store));
  const cx={notify(){}};
  Object.assign(form,{cfg:{home:"/bots"},bots:[],adding:"codex",botName:{value:()=>"demo"},
    botPurpose:{value:()=>"개발"},load(){},fit(){},hb(){throw Error("failed")}});
  await form.createBot(cx);
  expect(purpose(form.cfg,"demo",store)).toBe("");
  form.hb=async args=>calls.push(args);
  await form.createBot(cx);
  expect(calls).toEqual([["bot","create","demo","--agent","codex"],["bot","up","demo"]]);
  expect(purpose(form.cfg,"demo",store)).toBe("개발");
  Object.assign(form,{editPurpose:"demo",adding:"purpose",botPurpose:{value:()=>"검증"},toggleAdd(){}});
  await form.createBot(cx);
  expect(purpose(form.cfg,"demo",store)).toBe("검증");
  expect(calls).toHaveLength(2);
});
