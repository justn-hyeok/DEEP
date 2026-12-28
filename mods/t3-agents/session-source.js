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
  const read=async ids=>{
    // The path is relative to the executing Mac. Only thread IDs become arguments.
    const script='export PATH="$HOME/.bun/bin:/opt/homebrew/bin:$PATH"; exec bun "$HOME/.config/herdr-app/mods/t3-agents/codex-children.mjs" "$@"';
    const result=await exec("/bin/sh",["-c",script,"deep-children",...ids],{on,timeout:5000});
    if (result.code!==0) throw Error("Codex metadata unavailable");
    return JSON.parse(result.stdout);
  };
  const roots=await read([]);
  const bound=bindThreads(roots,terminals(),agents(),on);
  return {on,roots,rows:bound.size ? await read([...bound.keys()]) : []};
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
        const remote=cfg.machine || cfg.remote;
        const hosts=[null];
        if (remote && agents().some(a=>a.address.startsWith(remote+"/") && /codex/i.test(a.app || a.program?.name || "")))
          hosts.push(remote);
        const snapshots=await Promise.all(hosts.map(on=>snapshot(on).catch(()=>null)));
        view.threadSnapshots=snapshots.filter(Boolean);
      } catch { view.threadSnapshots=[]; }
      finally { view.threadLoading=false;cx.notify(); }
    });
  };
  refresh(cx);
  cx.timer.every(10000,refresh);
}
