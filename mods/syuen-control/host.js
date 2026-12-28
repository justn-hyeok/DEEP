// The bots and their registry live on one Mac. Another Mac sees that Mac's ids as
// "<machine>/<id>", and that Mac sees this one as "home/<id>".
// toHost/toHere translate ids; hostView shows the window as the bots' Mac would see it.
export function hostView(machine) {
  const prefix = machine + "/";
  const toHost = id => !machine || typeof id !== "string" || !id ? id
    : id.startsWith(prefix) ? id.slice(prefix.length) : "home/" + id;
  const toHere = id => !machine || typeof id !== "string" || !id ? id
    : id.startsWith("home/") ? id.slice(5) : prefix + id;
  if (!machine) return { toHost, toHere, spaces: x => x, terminals: x => x, panes: x => x, rows: x => x };
  let raw, rows;
  return {
    toHost, toHere,
    spaces: list => list.map(s => ({...s, id: toHost(s.id), machine: s.machine === machine ? null : s.machine || "home",
      tabs: s.tabs.map(t => ({...t, id: toHost(t.id)}))})),
    terminals: list => list.map(t => ({...t, address: toHost(t.address), parent: toHost(t.parent)})),
    panes: list => list.map(p => ({...p, tab: toHost(p.tab), terminal: toHost(p.terminal)})),
    // The same input array gives the same output array: selection() caches by identity.
    rows: next => {
      if (next !== raw) {
        raw = next;
        rows = next.map(r => ({...r, id: toHere(r.id), terminal: toHere(r.terminal), options: r.options.map(toHere),
          jobs: r.jobs.map(j => ({...j, id: toHere(j.id), space: toHere(j.space)}))}));
      }
      return rows;
    },
  };
}
