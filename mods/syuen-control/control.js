// A worker identifies the project. Only a live agent in Bots may supply input.
export function panels(spaces, terminals, registry, home, panes, choice) {
  const botTabs = new Map(spaces.filter(s => !s.machine && s.folder === home)
    .flatMap(s => s.tabs.map(t => [t.id, t.name])));
  const live = new Map(terminals.filter(t => t.state === "live").map(t => [t.address,t]));
  const sources = [];
  for (const p of panes) {
    const t = live.get(p.terminal);
    if (!t || !botTabs.has(p.tab) || t.labels?.["hb.worker"] || p.terminal.includes("/")) continue;
    const dir = p.cwd || t.cwd;
    const bot = t.labels?.["hb.bot"] || (p.app && dir?.startsWith(home + "/") && dir.slice(home.length+1));
    if (!bot || bot.includes("/")) continue;
    sources.push({ bot, terminal: p.terminal, name: botTabs.get(p.tab) });
  }
  const groups = new Map();
  for (const [name,w] of Object.entries(registry ?? {})) {
    if (!w?.terminal || !w.bot) continue;
    const repos = spaces.filter(s => s.folder !== home && (s.machine || null) === (w.on || null) &&
      (w.space ? w.space === s.id : w.repo === s.folder));
    if (repos.length !== 1) continue;
    const id = w.on && !w.terminal.includes("/") ? w.on + "/" + w.terminal : w.terminal;
    const worker = live.get(id);
    if (!worker || (worker.labels?.["hb.worker"] ?? worker.name) !== name) continue;
    if (w.split) {
      const origin = live.get(w.controller);
      const thread = origin?.labels?.["revive.session"] || origin?.labels?.["hb.thread"];
      if (w.source?.pid && (origin?.foreground?.pid ? origin.foreground.pid !== w.source.pid : origin?.pid !== w.source.rootPid)) continue;
      if (worker.labels?.["hb.split"] !== w.split || !w.source || origin?.created_ms !== w.source.created ||
          ((thread || !w.source.pid) && thread !== w.source.thread) || worker.labels["hb.controller"] !== w.controller) continue;
    }
    const options = sources.filter(s => s.bot === w.bot);
    if (!options.length) continue;
    const linked = worker.labels?.["hb.controller"] || w.controller;
    const selected = w.split ? linked : choice(id) || linked || worker.parent;
    const owner = options.find(o => o.terminal === selected) ||
      (!linked && options.length === 1 ? options[0] : null);
    const key = owner?.terminal || id;
    if (!groups.has(key)) groups.set(key, {
      terminal: owner?.terminal || null, id: key, name: options[0].name,
      options: owner ? [] : options.map(o => o.terminal), jobs: []
    });
    groups.get(key).jobs.push({ id, name, space: repos[0].id });
  }
  return [...groups.values()];
}

// Only routing fields matter. Herdr returns fresh snapshots even for focus and output changes.
export function panelCache() {
  let previous, rows, choices;
  return (spaces, terminals, registry, home, panes, choice) => {
    const next = [home, spaces.length, terminals.length];
    const tabs = new Set();
    for (const s of spaces) {
      next.push(s.id, s.folder, s.machine);
      if (s.machine || s.folder !== home) continue;
      next.push(s.tabs.length);
      for (const t of s.tabs) {
        tabs.add(t.id);
        next.push(t.id, t.name);
      }
    }
    for (const t of terminals) {
      next.push(t.address, t.state, t.name, t.cwd, t.parent, t.created_ms, t.pid, t.foreground?.pid, t.labels?.["hb.thread"], t.labels?.["revive.session"], t.labels?.["hb.split"],
        t.labels?.["hb.worker"], t.labels?.["hb.controller"], t.labels?.["hb.bot"]);
    }
    const firstPane = next.length;
    next.push(0);
    for (const p of panes) {
      if (tabs.has(p.tab)) next.push(p.tab, p.terminal, p.cwd, p.app);
    }
    next[firstPane] = next.length;
    const workers = Object.entries(registry ?? {});
    next.push(workers.length);
    for (const [name,w] of workers) {
      next.push(name, w?.terminal, w?.bot, w?.repo, w?.space, w?.on, w?.controller, w?.split, w?.source?.created, w?.source?.pid, w?.source?.rootPid, w?.source?.thread);
    }
    if (previous && next.length === previous.length && next.every((v,i) => v === previous[i])) {
      let changed = false;
      for (const [id,value] of choices) if (choice(id) !== value) { changed = true; break; }
      if (!changed) return rows;
    }
    const selected = new Map();
    rows = panels(spaces, terminals, registry, home, panes, id => {
      const value = choice(id);
      selected.set(id, value);
      return value;
    });
    previous = next;
    choices = selected;
    return rows;
  };
}

// Rows are replaced as a unit. The active tab and its panes change independently.
const bySpace = new WeakMap();
export function selection(rows, spaces, panes) {
  const space = spaces.find(s => s.active);
  const tab = space?.tabs.find(t => t.active);
  if (!tab) return new Map();
  let index = bySpace.get(rows);
  if (!index) {
    index = new Map();
    for (const row of rows) for (const job of row.jobs) {
      if (!index.has(job.space)) index.set(job.space, new Map());
      const groups = index.get(job.space);
      if (!groups.has(row.id)) groups.set(row.id, []);
      groups.get(row.id).push(job);
    }
    bySpace.set(rows, index);
  }
  const groups = index.get(space.id);
  if (!groups) return new Map();
  const here = new Set();
  for (const p of panes) if (p.tab === tab.id) here.add(p.terminal);
  const local = new Map();
  for (const [id,jobs] of groups) {
    const selected = jobs.filter(j => here.has(j.id));
    if (selected.length) local.set(id, selected);
  }
  return local.size ? local : groups;
}
