import { bindThreads } from "./session-source.js";
import { shortTitle, titleDue } from "./session-title.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, shared, setShared } from "herdr";
import { workBadge, workText } from "./work.js";
import { kidStatus } from "./tree.js";
import { workerForest, workerTime } from "./worker-tree.js";
import { readLocal } from "./store.js";

// Shared bot labels and worker registry IDs refer to the same owners.
const slots = new Map([["라피",0],["rapi",0],["슈엔",1],["syuen",1],["마리안",2],["marian",2],["아비스타",3],["avistar",3]]);
const colors = ["#FF3838","#994FFF","#C32287","#30489B","#F6BF72","#F99AD5","#BCCF78","#97AEFF"];
const botInk = bot => ["#FF8080","#C69AFF","#FF82C9","#9DAFFF"][slots.get(bot)] ?? botColor(bot);
function botColor(bot) {
  if (!bot) return null;
  const slot=slots.get(bot) ?? (4+[...bot].reduce((h,c)=>(h*31+c.codePointAt(0))>>>0,0)%4);
  return colors[slot];
}
function hostOf(k,a,spaces,local="로컬") {
  const address = k.address;
  const space=spaces?.find(s=>s.id===(a?.space || k.labels?.["herdr.space"]));
  const remote=address.includes("/") ? address.split("/")[0] : k.machine || space?.machine;
  return remote ? remote : local;
}
function attachThreads(data,snapshot) {
  if (snapshot?.discovery) {
    const prefix=snapshot.on ? snapshot.on+"/" : "";
    const {ordered,targets}=snapshot.discovery;
    const all=data.all.map(k=>{
      const target=k.address.startsWith(prefix) && targets[k.address.slice(prefix.length)];
      return target ? {...k,target} : k;
    });
    const known=new Set(all.map(k=>k.address));
    for(const row of ordered) {
      const address=prefix+row.id,parent=row.parent ? prefix+row.parent : null;
      if(known.has(address) || (parent && !known.has(parent))) continue;
      known.add(address);
      all.push({address,parent,target:row.target,internal:row,state:"live",status:row.state,
        created_ms:row.started,status_ms:row.updated});
    }
    data={...data,all};
  }
  if (!snapshot?.rows?.length) return data;
  const ids=bindThreads(snapshot.roots,data.all,data.visibleAgents??[],snapshot.on);
  const extra=[];
  for (const child of snapshot.rows) {
    const parent=ids.get(child.parent);
    if (!parent || ids.has(child.id)) continue;
    const address=(snapshot.on ? snapshot.on+"/" : "")+"codex:"+child.id;
    ids.set(child.id,address);
    extra.push({address,parent,internal:child,state:"live",status:child.state==="closed"?"done":child.state,
      created_ms:child.started,status_ms:child.updated});
  }
  return {...data,all:[...data.all,...extra]};
}
const engine = t => workText(t.program?.name || t.report?.app || t.app || t.agent) || "터미널";
export function monitorEntries(view,t,data) {
  for (const snapshot of view.threadSnapshots ?? []) data=attachThreads(data,snapshot);
  const agents = new Map((data.visibleAgents ?? []).map(a=>[a.address,a]));
  const listed = new Map(data.listed);
  for (const [id,a] of agents) listed.set(id,a.status);
  const owner = new Map(), chats = new Map(), detached = [];
  const index=shared("xforce.sessionIndex") ?? [];
  const selected=data.botScope;
  const scope=selected && index.find(b=>b.key===selected)?.bot;
  const labels=new Map(index.map(b=>[b.key,b.bot]));
  const questions=[];
  for (const b of index) {
    for (const id of b.ids) owner.set(id,b.bot);
    for (const c of b.chats) {
      if (!c.terminal) { if(!scope || b.bot===scope) detached.push({...c,bot:b.bot}); }
      else { owner.set(c.terminal,b.bot); chats.set(c.terminal,c); }
    }
  }
  for (const id of owner.keys()) if (!listed.has(id)) listed.set(id,null);
  for (const a of agents.values()) {
    const label=labels.get(a.tab_name) || index.find(b=>b.bot===a.tab_name)?.bot;
    if (!owner.has(a.address) && label) owner.set(a.address,label);
  }
  const jobs = new Map((shared("xforce.spaceJobs") ?? []).map(j => [j.id,j]));
  const entries = [], folded = view.workerFolds ??= new Set(readLocal("workerFolds",["shells","saved"]));
  const state = k => jobs.get(k.address)?.state === "paused" ? "paused" : kidStatus(k,listed);
  const filter = view.projects ? view.filter : "all";
  const all = !filter || filter==="all";
  const seen = new Set();
  let total=0, workers=0, busy=0, alert=0;
  function keep(node,depth,inherited,tab) {
    const k=node.term, st=state(k);
    seen.add(k.address);
    const job=jobs.get(k.address);
    node.selected=k.address===data.shown;
    node.bot=owner.get(k.address)||labels.get(job?.bot)||job?.bot||inherited;
    const current=agents.get(k.address)?.tab || k.labels?.["herdr.tab"] || tab;
    if (["blocked","error"].includes(st)) questions.push(node);
    node.kids=node.kids.filter(child=>keep(child,depth+1,node.bot,current));
    if (node.kids.some(c=>c.selected)) node.selected=true;
    const matches=(!scope || scope===node.bot) && (all || (filter==="tab" ?
      !!current && current===data.currentTab : st===filter));
    if (!matches && !node.kids.length) return false;
    node.alert=Number(["blocked","error"].includes(st));
    node.busy=Number(st==="working");
    node.n=0;
    alert+=node.alert; busy+=node.busy;
    if (depth || k.labels?.["hb.worker"]) workers++; else total++;
    for (const c of node.kids) { node.n+=1+c.n; node.alert+=c.alert; node.busy+=c.busy; }
    return true;
  }
  const roots=workerForest(data.all,listed).filter(r=>keep(r,0));
  if(view.focusedWorker!==data.shown) {
    view.focusedWorker=data.shown;
    if(data.shown) {
      const reveal=(n,parent)=>{
        if(!n.selected) return;
        // Open a fold only to show a focused child. Focusing the parent itself keeps it as the person left it.
        if(n.kids.some(child=>child.selected)) folded.delete("wm-"+n.term.address);
        if(all && !n.n && state(n.term)==="done")
          folded.add(parent ? "done-"+parent.term.address : "recent");
        n.kids.forEach(child=>reveal(child,n));
      };
      roots.forEach(root=>reveal(root,null));
    }
  }
  const shells=scope?[]:data.all.filter(k=>k.state==="live" && !seen.has(k.address) && !k.labels?.["hb.daemon"]);
  const order=new Map((data.list??[]).map((a,i)=>[a.address,i]));
  const rank=r=>r.alert?0:r.busy?1:r.n?2:3;
  roots.sort((a,b)=>rank(a)-rank(b) ||
    (order.get(a.term.address)??Infinity)-(order.get(b.term.address)??Infinity));
  const add=(key,h,el)=>entries.push({key,h:h+1,el});
  const fold=key=>(_e,cx)=>{
    if(folded.has(key)) folded.delete(key); else folded.add(key);
    // Without this, reloading the mod or the app opened every fold.
    localStorage.setItem("workerFolds",JSON.stringify([...folded]));
    cx.notify();
  };
  const line=(key,h)=>h_flex().id(key).h(h).flex_none().items_center().gap(6).px(7).rounded(6)
    .cursor_pointer().hover(x=>x.bg(t.hover)).text_size(12).text_color(t.foreground);
  const text=label=>div().flex_1().min_w(0).truncate().child(label);
  const arrow=key=>folded.has(key)?"▸":"▾";
  const alerts=n=>div().text_color(t.blocked).font_semibold().child("확인 "+n);
  for (const q of questions) {
    const id=q.term.address, key="ask-"+id;
    add(key,30,()=>line(key,30).bg("#382B20").text_color("#FFCC8B")
      .on_click(()=>run(agents.has(id)?"agent.focus":"terminal.peek",{terminal:id}))
      .child(text([hostOf(q.term,agents.get(id),data.sp,view.localHost),state(q.term)==="error"?"! 오류":"? 응답 필요",q.bot,workText(q.term.name)||engine(q.term),id].filter(Boolean).join(" · "))));
  }
  add("wm",26,()=>line("wm",26).text_color(t.muted).text_size(11).on_click(fold("wm")).child(arrow("wm"))
    .tooltip("접으면 기존 Agents 목록으로 전환")
    .child(text("세션 "+total+" · 워커 "+workers+" · 진행 "+busy)).when(alert>0,el=>el.child(alerts(alert))));
  if (folded.has("wm")) return entries;
  const titles=view.sessionNames ??= new Map();
  const tabs=new Map((data.sp??[]).flatMap(space=>space.tabs.map(tab=>[tab.id,tab])));
  const peers=new Map();
  for(const a of agents.values()) peers.set(a.tab,(peers.get(a.tab)||0)+1);
  const labelsById=new Map(), repeats=new Map();
  for(const k of data.all) {
    if(k.state!=="live" || k.internal) continue;
    const id=k.address,a=agents.get(id),job=jobs.get(id),chat=chats.get(id),tab=tabs.get(a?.tab);
    const bot=owner.get(id);
    const custom=name=>{
      const value=workText(name);
      return value && value!==bot && value!==id && value!==engine(k) && (!bot || labels.get(value)!==bot) &&
        !/^hb-/.test(value) ? value : "";
    };
    const manual=custom(a?.pane_name) || (!k.parent && tab?.named && peers.get(a.tab)===1 && custom(tab.name));
    const app=k.report?.app || a?.app || k.program?.key;
    const key=[k.created_ms,k.pid,app,chat?.id,k.labels?.["revive.session"],k.labels?.["hb.thread"]].join(":");
    let cached=titles.get(id);
    if(cached?.key!==key) {cached={key}; titles.set(id,cached);}
    const now=data.now ?? Date.now();
    if((!cached.title || titleDue(cached.checked,now)) && /^(codex|claude|claude-code|gemini|agy|antigravity)$/i.test(app)) {
      cached.checked=now;
      const candidate=shortTitle(k.title || a?.title);
      if(candidate && ![id,bot,engine(k),k.name,k.cwd?.split("/").pop()].includes(candidate))
        cached.title=candidate;
    }
    const fallback=workText(k.labels?.["hb.worker"]) || custom(k.name) || workText(job?.name);
    const label=manual || chat?.title || (job?.kind==="worker" && shortTitle(job.title)) ||
      cached.title || shortTitle(job?.title) || fallback || (!k.parent && custom(a?.tab_name)) || (bot && "제목 없음 · "+id);
    if(!label) continue;
    labelsById.set(id,label);
    repeats.set(label,(repeats.get(label)||0)+1);
  }
  for(const id of titles.keys()) if(!seen.has(id)) titles.delete(id);
  const hasFocus=!!data.shown && seen.has(data.shown);
  const names=Object.fromEntries(labelsById);
  const nameKey=JSON.stringify(names);
  if (view.nameKey!==nameKey) {
    view.nameKey=nameKey;
    if (typeof setShared==="function") setShared("xforce.displayNames",names);
  }
  function draw(node,depth,inherited) {
    const k=node.term,id=k.address,key="wm-"+id,a=agents.get(id),chat=chats.get(id);
    const inner=k.internal;
    const label=inner ? (!k.parent?"부모 미확인 · ":"")+inner.role.replaceAll("_"," ") : labelsById.get(id);
    const host=hostOf(k,a,data.sp,view.localHost)+(k.target?" → "+k.target:"");
    const selected=id===data.shown;
    const name=inner ? inner.engine || "Codex" : chat?.model || engine(k);
    const since=a?.since || k.status_ms;
    const st=state(k),age=workerTime({status_ms:since,created_ms:k.created_ms},data.now);
    const long=st==="working" && since && data.now-since>=1800000;
    const bot=node.bot || inherited;
    const color=botColor(bot);
    const job=jobs.get(id);
    const activity=job?.updatedAt && workerTime({status_ms:job.updatedAt},data.now);
    const summary=[job?.outcome || job?.phase,job?.progress].filter(Boolean).join(" ");
    const subtitle=[inner?.engine || inner?.name || summary || (label && name),node.n && "하위 "+node.n,age].filter(Boolean).join(" · ");
    const trace=[job?.ticket && "티켓 "+job.ticket,job?.runId && "실행 "+job.runId,
      activity && "최근 보고 "+(activity==="방금"?activity:activity+" 전"),job?.resume,
      long && "30분 이상 진행 중"].filter(Boolean);
    const open=inner ? fold(key+"-info") : ()=>run(a?"agent.focus":"terminal.peek",{terminal:id});
    const tint=color || "#8995AE";
    const wash=selected?"#48F2FF30":tint+(depth?"25":"38");
    const opacity=hasFocus && !selected ? 0.75 : 1;
    add(key,48,()=>line(key,48).opacity(opacity).pl(8).bg(wash).hover(x=>x.bg(selected?"#48F2FF40":tint+"50"))
      .when(depth>0,x=>x.ml(Math.min(depth,4)*10))
      .border(1).border_color(selected?"#48F2FF":"#00000000")
      .tooltip([bot,label,host,inner?name+" · "+inner.id:id,subtitle,...trace,(chat?.turns??k.turn??0)+"턴"].filter(Boolean).join("\n")).on_click(open)
      .child(node.n ? div().id(key+"-fold").px(4).on_click((e,cx)=>{cx.stop_propagation();fold(key)(e,cx);}).child(arrow(key)):
        div().text_color(botInk(bot)||t.muted).child(depth?"└":""))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().font_semibold().truncate().child((chat?.unread?"✉ "+chat.unread+"  ":"")+(label||name+" · "+id)))
        .child(h_flex().min_w(0).gap(5).text_size(11)
          .child(div().flex_none().font_semibold().px(4).rounded(3).bg("#00000044").text_color(host===(view.localHost || "로컬")?t.foreground:"#FFD389").child(host))
          .when(!!color && (!depth || bot!==inherited),x=>x.child(div().flex_none().font_semibold().text_color(botInk(bot)).child(bot)))
          .child(div().flex_1().min_w(0).truncate().text_color(long?t.blocked:t.foreground).child(subtitle || name))))
      .when(folded.has(key)&&node.alert>0,x=>x.child(alerts(node.alert)))
      .when(!!st,x=>x.child(inner && (st==="unknown" || inner.state==="closed") ?
        div().text_size(11).text_color(t.foreground).child(inner.state==="closed"?"종료":"미확인") :
        workBadge(t,st,key+"-state"))));
    if(inner && folded.has(key+"-info")) add(key+"-info",28,()=>line(key+"-info",28)
      .ml(12).opacity(opacity).bg(wash).on_click(fold(key+"-info")).child(text(name+" · "+host+" · "+(inner.pid ? "PID "+inner.pid : inner.id.split(":").pop().slice(0,8))+" · "+age)));
    if (folded.has(key)) return;
    const done=[];
    for (const child of node.kids) {
      if(all && !child.n && state(child.term)==="done") done.push(child);
      else draw(child,depth+1,bot);
    }
    if(done.length) {
      const group="done-"+id;
      add(group,28,()=>line(group,28).pl(22).text_color(t.muted).on_click(fold(group))
        .child(folded.has(group)?"▾":"▸").child("완료 "+done.length+"개"));
      if(folded.has(group)) for(const child of done) draw(child,depth+1,bot);
    }
  }
  const recent=[];
  for(const root of roots) {
    if(all && !root.n && state(root.term)==="done") recent.push(root);
    else draw(root,0);
  }
  if (recent.length) {
    add("recent",30,()=>line("recent",30).on_click(fold("recent")).child(folded.has("recent")?"▾":"▸").child("최근 완료 "+recent.length));
    if (folded.has("recent")) for(const root of recent.sort((a,b)=>b.term.status_ms-a.term.status_ms)) draw(root,0);
  }
  if(!roots.length) add("empty",30,()=>div().h(30).px(10).text_size(12).text_color(t.muted).child("조건에 맞는 세션 없음"));
  function section(key,label,items,render) {
    if(!all || !items.length) return;
    add(key,30,()=>line(key,30).on_click(fold(key)).child(arrow(key)).child(text(label+" "+items.length)));
    if(!folded.has(key)) items.forEach(render);
  }
  section("saved","분리된 대화",detached,c=>add("saved-"+c.id,30,()=>div().h(30).px(10).text_size(12)
    .rounded(6).bg((botColor(c.bot)||"#8995AE")+"38").text_color(t.foreground)
    .tooltip("D.E.E.P. 봇 메뉴에서 같은 ID로 이어가기").child([c.bot,c.title || c.id.slice(0,8),c.turns+"턴",c.unread?"✉ "+c.unread:""].filter(Boolean).join(" · "))));
  section("shells","일반 터미널",shells,k=>draw({term:k,kids:[],n:0},0));
  return entries;
}
