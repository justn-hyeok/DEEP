import {exec,readTextFile,appHome,agents,terminals,checking} from "herdr";

export function bindThreads(roots,live,panes,on=null) {
  const byAddress=new Map(panes.map(a=>[a.address,a]));
  const result=new Map(), seen=new Set();
  for (const t of live) {
    const a=byAddress.get(t.address);
    if (t.state!=="live" || (t.address.includes("/") ? t.address.split("/")[0] : t.machine || null)!==on ||
        !/codex/i.test(a?.app || t.report?.app || t.program?.key || a?.program?.name || "")) continue;
    const id=t.labels?.["revive.session"] || t.labels?.["hb.thread"];
    const title=(t.title || a?.title || "").replace(/^[^\p{L}\p{N}]+/u,"").split(/\s+\|\s+/)[0].trim();
    const root=id ? roots.find(r=>r.id===id) :
      roots.find(r=>r.uniqueName && r.name===title && r.cwd===t.cwd);
    if (!root) continue;
    if (seen.has(root.id)) {result.delete(root.id);continue;}
    seen.add(root.id);
    result.set(root.id,t.address);
  }
  return result;
}

async function snapshot(on) {
  const read=async (ids,processes=false)=>{
    // The path is relative to the executing Mac. Only terminal IDs, PIDs and thread IDs become arguments.
    const script='export PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:$PATH"; exec bun "$HOME/.config/herdr-app/mods/t3-agents/codex-children.mjs" "$@"';
    const command=processes ? script.replace("codex-children.mjs","discovery.mjs") : script;
    const result=await exec("/bin/sh",["-c",command,"deep-children",...ids],{on,timeout:5000});
    if (result.code!==0) throw Error("Worker metadata unavailable");
    return JSON.parse(result.stdout);
  };
  const prefix=on ? on+"/" : "";
  const addresses=terminals().filter(t=>t.state==="live" && t.address.startsWith(prefix))
    .filter(t=>/^t[a-z0-9]+$/.test(t.address.slice(prefix.length)))
    .map(t=>t.address.slice(prefix.length)+":"+(Number(t.foreground?.pid)||0));
  const [roots,discovery]=await Promise.all([read([]).catch(()=>[]),read(addresses,true).catch(()=>null)]);
  const bound=bindThreads(roots,terminals(),agents(),on);
  return {on,roots,discovery,rows:bound.size ? await read([...bound.keys()]).catch(()=>[]) : []};
}

export function watchThreads(view,cx) {
  if (checking()) return;
  const refresh=cx=>{
    if (view.threadLoading) return;
    view.threadLoading=true;
    cx.spawn(async cx=>{
      try {
        const path=appHome()+"/mods/xforce-side/config.json";
        const cfg=JSON.parse(await readTextFile(path) || "{}");
        view.localHost=cfg.localHost || "로컬";
        view.hostNames=cfg.hostNames;
        const allowed=new Set([cfg.machine,cfg.remote,...(Array.isArray(cfg.discoveryHosts)?cfg.discoveryHosts:[])]);
        const hosts=[null,...new Set(terminals().filter(t=>t.state==="live" && t.address.includes("/"))
          .map(t=>t.address.split("/")[0]).filter(h=>allowed.has(h) && /^[a-zA-Z0-9][\w.-]*$/.test(h)))];
        const snapshots=await Promise.all(hosts.map(on=>snapshot(on).catch(()=>null)));
        view.threadSnapshots=snapshots.filter(Boolean);
      } catch { view.threadSnapshots=[]; }
      finally { view.threadLoading=false;cx.notify(); }
    });
  };
  refresh(cx);
  cx.timer.every(10000,refresh);
}
