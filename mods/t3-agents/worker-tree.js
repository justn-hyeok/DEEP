// Only explicit parent edges constitute delegation. A split, a matching cwd,
// and even a shared bot or tab are insufficient evidence.
export function workerForest(terminals, listed = new Map()) {
  const live = new Map(terminals.filter(t => t.state === "live").map(t => [t.address,t]));
  const children = new Map(), roots = new Set(), nodes = new Map();
  const isAgent = t => t && (t.status || t.program?.agent || listed.has(t.address) || t.labels?.["hb.worker"]);
  const parent = t => {
    if (t.parent) return t.parent;
    const controller = t.labels?.["hb.controller"];
    if (!t.labels?.["hb.worker"] || !controller) return null;
    // hb.controller is local to the launching core, not the remote worker.
    if (!controller.includes("/")) return t.address.includes("/") ? null : controller;
    // "office/t1" means the same terminal on every Mac; a machine we do not list is this one.
    const [host, id] = controller.split("/");
    return [...live.keys()].some(k => k.startsWith(host + "/")) ? controller : id;
  };
  for (const t of live.values()) {
    if (!isAgent(t)) continue;
    const seen = new Set([t.address]);
    let p = live.get(parent(t));
    while (p && !isAgent(p) && parent(p) && !seen.has(p.address)) {
      seen.add(p.address);
      p = live.get(parent(p));
    }
    if (!p || seen.has(p.address)) continue;
    if (!children.has(p.address)) children.set(p.address, []);
    children.get(p.address).push(t);
    nodes.set(t.address,p.address);
  }
  for (const [id,t] of live) {
    if (!nodes.has(id) && (isAgent(t) || children.has(id))) roots.add(id);
  }
  const group = t => ({term:t, kids:(children.get(t.address) ?? []).map(group)});
  // Cycles have no root and are omitted. A child is attached at most once.
  return [...roots].map(id => group(live.get(id)));
}

export function workerTime(t, now) {
  const start = t.status_ms || t.created_ms;
  if (!start) return "";
  const minutes = Math.max(0, Math.floor((now-start)/60000));
  return minutes < 1 ? "방금" : minutes < 60 ? minutes+"분" : Math.floor(minutes/60)+"시간 "+minutes%60+"분";
}
