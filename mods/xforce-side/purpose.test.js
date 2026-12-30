import {expect,test} from "bun:test";
import {purpose,savePurpose,validatePurpose} from "./purpose.js";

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
