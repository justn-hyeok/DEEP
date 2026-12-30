import assert from "node:assert/strict";
import {workerForest,workerTime} from "./worker-tree.js";
const t=(address,parent=null,extra={})=>({address,state:"live",status:"idle",parent,...extra});
const f=workerForest([t("p"),t("split"),t("shell","p",{status:null}),t("a","shell"),t("b","a"),
 t("gone","p",{state:"finished"}),t("x","y"),t("y","x"),t("w",null,{labels:{"hb.worker":"w","hb.controller":"p"}}),
 t("home/w",null,{labels:{"hb.worker":"w","hb.controller":"p"}})]);
assert.deepEqual(f.map(r=>r.term.address),["p","split","home/w"]);
assert.equal(f[0].term.address,"p");
assert.deepEqual(f[0].kids.map(n=>n.term.address),["a","w"]);
assert.equal(f[0].kids[0].kids[0].term.address,"b");
const w=t("home/w",null,{labels:{"hb.worker":"w","hb.controller":"office/p"}});
assert.deepEqual(workerForest([t("p"),w])[0].kids.map(n=>n.term.address),["home/w"]);
assert.deepEqual(workerForest([t("office/p"),{...w,address:"w"}])[0].kids.map(n=>n.term.address),["w"]);
assert.equal(workerForest([t("p"),t("office/x"),w]).length,3);
assert.equal(workerTime({status_ms:1000},1801000),"30분");
const live=workerForest([t("t1w7"),...Array.from({length:5},(_,i)=>t("c"+i,"t1w7"))]);
assert.equal(live[0].kids.length,5);
console.log("tree checks passed");
// Exercise the entries with the host's UI imports replaced by inert data helpers.
import {readFileSync} from "node:fs";
import {readLocal} from "./store.js";
const stored=new Map();
Object.assign(globalThis,{readLocal,localStorage:{getItem:k=>stored.get(k)??null,setItem:(k,v)=>stored.set(k,v)}});
const helpers=readFileSync(new URL("./session-title.js",import.meta.url),"utf8").replaceAll("export function","function");
const body=helpers+"\n"+readFileSync(new URL("./worker-monitor.js",import.meta.url),"utf8")
  .replace(/^import .*;$/gm,"").replace("export function","function");
const monitor=Function("workerForest","workerTime","shared","kidStatus","workText",body+"\nreturn monitorEntries")(workerForest,workerTime,()=>[],k=>k.status,x=>x||"");
const data={all:[t("p"),t("a","p"),t("b","a",{status:"working"}),t("c","p",{status:"done"})],listed:new Map()};
const keys=(filter,folds=[])=>monitor({projects:true,filter,workerFolds:new Set(folds)},{},data).map(e=>e.key);
assert.deepEqual(keys("all"),["wm","wm-p","wm-a","wm-b","done-p"]);
assert.deepEqual(keys("working"),["wm","wm-p","wm-a","wm-b"]);
assert.deepEqual(keys("done"),["wm","wm-p","wm-c"]);
assert.deepEqual(keys("paused"),["wm","empty"]);
assert.deepEqual(keys("all",["wm-p"]),["wm","wm-p"]);
console.log("monitor checks passed");
data.all.push(t("solo"),t("newSplit"),t("zsh",null,{status:null,program:{shell:true}}));
assert.deepEqual(keys("all"),["wm","wm-p","wm-a","wm-b","done-p","wm-solo","wm-newSplit","shells","wm-zsh"]);
assert.deepEqual(keys("all",["wm"]),["wm"]);
assert.deepEqual(keys("all",["shells","wm-p"]),["wm","wm-p","wm-solo","wm-newSplit","shells"]);
data.all.push(t("remote/sh",null,{status:null}), t("daemon",null,{status:null,labels:{"hb.daemon":"yes"}}));
assert.equal(keys("all").at(-1),"wm-remote/sh");
assert(!keys("all").includes("wm-daemon"));
const palette={planner:["#111111","#222222"],"기획":["#111111","#222222"]};
const color=Function("shared",body+"\nreturn botColor")(key=>key==="xforce.botColors"?palette:undefined);
assert.equal(color("planner"),"#111111");
assert.equal(color("planner"),color("기획"));
assert.match(color("unlisted"),/^#[0-9A-F]{6}$/);
assert.equal(color("unlisted"),color("unlisted"));
assert.equal(color(undefined),null);

const scoped=Function("workerForest","workerTime","shared","kidStatus","workText",body+"\nreturn monitorEntries")(workerForest,workerTime,
 key=>key==="xforce.filterBot"?"planner":key==="xforce.sessionIndex"?[{key:"planner",bot:"기획",ids:["p"],chats:[]}]:[],k=>k.status,x=>x||"");
data.currentTab="tab1";
data.visibleAgents=[{address:"p",tab:"tab1",status:"idle"}];
data.all.push(t("outside",null,{status:"blocked"}));
const rows=filter=>scoped({projects:true,filter},{},{...data,botScope:"planner"}).map(e=>e.key);
assert.deepEqual(rows("tab"),["ask-outside","wm","wm-p","wm-a","wm-b","wm-c"]);
assert.deepEqual(rows("working"),["ask-outside","wm","wm-p","wm-a","wm-b"]);
assert.deepEqual(rows("all"),["ask-outside","wm","wm-p","wm-a","wm-b","done-p"]);
console.log("scope and alert checks passed");
assert.deepEqual(keys("all",["done-p","shells"]),["ask-outside","wm","wm-outside","wm-p","wm-a","wm-b","done-p","wm-c","wm-solo","wm-newSplit","shells"]);
data.currentTab="different";
assert.deepEqual(rows("tab"),["ask-outside","wm","empty"]);

const {shortTitle,firstTitle}=Function(body+"\nreturn {shortTitle,firstTitle}")();
assert.equal(shortTitle("✳ Herdr 세션 정리 | bots"),"Herdr 세션 정리");
assert.equal(firstTitle([{kind:"prompt",synthetic:true,text:"tool"},{kind:"prompt",text:"일단 배포 점검해줘"},{kind:"prompt",text:"후속 질문"}]),"배포 점검");
for(const s of ["git status","https://example.org","새 대화","토큰 확인","API_KEY=x","/tmp/example","ㄱㄱ"]) assert.equal(shortTitle(s),"");
assert(Array.from(shortTitle("이름이 아주 길어지는 경우에는 한 줄로 정리하도록 테스트를 진행합니다")).length<=28);
const v={projects:true,filter:"all"};
const sample={all:[t("p",null,{title:"Herdr 정리 | bots",program:{key:"codex"}})],visibleAgents:[{address:"p",tab:"one"}],sp:[{tabs:[{id:"one",named:true,name:"기획"}]}]};
scoped(v,{},sample);
assert.equal(JSON.parse(v.nameKey).p,"Herdr 정리");
sample.all[0].title="다음 요청";
scoped(v,{},sample);
assert.equal(JSON.parse(v.nameKey).p,"Herdr 정리");
sample.visibleAgents[0].pane_name="내가 정한 제목";
scoped(v,{},sample);
assert.equal(JSON.parse(v.nameKey).p,"내가 정한 제목");
const timed={projects:true,filter:"all"};
delete sample.visibleAgents[0].pane_name;
sample.now=1000;
sample.all[0].title="첫 번째 주제";
scoped(timed,{},sample);
sample.all[0].title="바뀐 주제";
sample.now+=599999;
scoped(timed,{},sample);
assert.equal(JSON.parse(timed.nameKey).p,"첫 번째 주제");
sample.now++;
scoped(timed,{},sample);
assert.equal(JSON.parse(timed.nameKey).p,"바뀐 주제");
sample.all[0].title="ㄱㄱ";
sample.now+=600000;
scoped(timed,{},sample);
assert.equal(JSON.parse(timed.nameKey).p,"바뀐 주제");
sample.visibleAgents[0].pane_name="내 제목";
sample.now+=600000;
scoped(timed,{},sample);
assert.equal(JSON.parse(timed.nameKey).p,"내 제목");

const source=readFileSync(new URL("./session-source.js",import.meta.url),"utf8")
  .replace(/^import .*;$/gm,"").replaceAll("export function","function");
const bind=Function(source+"\nreturn bindThreads")();
const host=Function(body+"\nreturn hostOf")();
assert.equal(host(t("t1"),null,[],"office"),"office");
assert.equal(host(t("home/t1")),"home");
assert.equal(host(t("server/t1")),"server");
assert.equal(host(t("other/t1")),"other");
assert.equal(host(t("server/t1"),null,[],"로컬",{server:"빌드 서버"}),"빌드 서버");
const roots=[{id:"root",name:"Herdr 설정",cwd:"/bots",uniqueName:1}];
const term=t("a",null,{title:"⠋ Herdr 설정 | bots",cwd:"/bots",program:{key:"codex"}});
assert.equal(bind(roots,[term],[]).get("root"),"a");
assert.equal(bind(roots,[term,{...term,address:"b"}],[]).size,0);
assert.equal(bind(roots,[{...term,address:"home/t1"}],[]).size,0);
assert.equal(bind(roots,[{...term,cwd:"/other"}],[]).size,0);
const linked=Function("workerForest","workerTime","shared","kidStatus","workText","bindThreads",
  body+"\nreturn monitorEntries")(workerForest,workerTime,()=>[],k=>k.status,x=>x||"",bind);
const children=[{id:"one",parent:"root",state:"done",role:"review"},
  {id:"two",parent:"root",state:"working",role:"research"}];
const active=linked({threadSnapshots:[{roots,rows:children}]}, {},{all:[term],shown:"a",visibleAgents:[]});
assert.deepEqual(active.map(r=>r.key),["wm","wm-a","wm-codex:two","done-a"]);
console.log("machine and Codex child checks passed");

assert.equal(host(t("t1"),null,[],"home"),"home");
assert.equal(host(t("office/t1"),null,[],"home"),"office");
const office={...term,address:"office/a"};
const remoteRows=linked({threadSnapshots:[{on:"office",roots,rows:children}]},{},
  {all:[office,term],shown:"office/a",visibleAgents:[]});
assert.deepEqual(remoteRows.map(r=>r.key),["wm","wm-office/a","wm-office/codex:two","done-office/a","wm-a"]);
console.log("cross-Mac bindings passed");
const mixed={on:"home",roots:[],rows:[],discovery:{targets:{t1:"build-host"},ordered:[
  {id:"proc:1",parent:"t1",engine:"Codex",role:"test",state:"working"},
  {id:"claude:2",parent:"proc:1",engine:"Claude",role:"review",state:"unknown"},
  {id:"claude:2",parent:"proc:1",engine:"Claude",role:"review",state:"unknown"},
  {id:"proc:3",parent:"gone",engine:"agy",role:"stale",state:"working"}
]}};
const mixedRows=linked({threadSnapshots:[mixed]}, {},{all:[t("home/t1")],visibleAgents:[]});
assert.deepEqual(mixedRows.map(r=>r.key),["wm","wm-home/t1","wm-home/proc:1","wm-home/claude:2"]);

const focusView={};
const focusRows=shown=>monitor(focusView,{},{
  all:[t("first"),t("second"),t("work","first",{status:"working"}),
    t("finished","first",{status:"done"}),t("old",null,{status:"done"})],
  listed:new Map(),shown
}).map(r=>r.key);
const initial=focusRows("first");
assert.deepEqual(focusRows("second"),initial);
assert.deepEqual(focusRows("work"),initial);
assert.deepEqual(focusRows("finished"),["wm","wm-first","wm-work","done-first","wm-finished","wm-second","recent"]);
const expanded=focusRows("old");
assert.deepEqual(expanded.slice(-2),["recent","wm-old"]);
assert.deepEqual(focusRows("second"),expanded);
focusView.workerFolds.add("wm-first");
assert(!focusRows("first").includes("wm-work"));
assert(focusRows("work").includes("wm-work"));
stored.set("workerFolds",JSON.stringify(["wm-first"]));
assert(!monitor({}, {}, {all:[t("first"),t("work","first",{status:"working"})],listed:new Map()}).some(r=>r.key==="wm-work"));
stored.clear();
console.log("Focus preserves row order and completion groups");
