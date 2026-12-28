import { isAutomationBot } from "./bot-order.js";
import { workerDetails } from "./jobs.js";

// Only status colors use fixed pairs. Idle and offline rows follow the selected theme.
export const BOT_COLORS = {
  paused:  { bg: "#865300", hover: "#986100", fg: "#FFFFFF" },
  broken:  { bg: "#7435B9", hover: "#823FC5", fg: "#FFFFFF" },
  blocked: { bg: "#BD243C", hover: "#CD3048", fg: "#FFFFFF" },
  working: { bg: "#B5DC50", hover: "#C7EA69", fg: "#172008" },
  done:    { bg: "#087345", hover: "#0A8050", fg: "#FFFFFF" },
};

const order = ["blocked", "broken", "working", "paused", "startup", "done", "idle"];

function chatState(status) {
  if (["shell", "failed", "error"].includes(status)) return "broken";
  if (status === "live") return "startup";
  return order.includes(status) ? status : "down";
}

export function automationResult(last) {
  if (!last) return ["–", "아직 안 돎"];
  if (!last.ended) return ["●", "실행 중"];
  const result = last.result === "ok" && last.message ? "unverified" : last.result;
  switch (result) {
    case "ok": return ["✔", "성공"];
    case "skipped": return ["○", "건너뜀"];
    case "delivered": return ["↗", "전달됨"];
    case "queued": return ["◷", "전달 대기"];
    case "archived": return ["!", "미전달 · 보관"];
    case "unverified": return ["!", "전달 미확인"];
    case "failed": return ["✕", "실패"];
    default: return ["✕", result || "결과 없음"];
  }
}

export function automationState(autos) {
  const enabled = autos.filter(a => a.enabled !== false);
  const down = autos.find(a => a.daemon_down)?.daemon_down;
  const failed = enabled.filter(a => a.error || a.watch_error || automationResult(a.last)[0] === "✕");
  const pending = enabled.filter(a => ["!", "◷"].includes(automationResult(a.last)[0]));
  const busy = autos.filter(a => a.last && !a.last.ended);
  const next = enabled.filter(a => a.next).sort((a,b) => a.next.localeCompare(b.next))[0];
  return { enabled, down, failed, pending, busy, next };
}

function activity(t, agent, fallback) {
  const raw = t?.status;
  // hb can see a review prompt before the terminal reports any agent status.
  if (fallback === "blocked" || raw === "blocked" || agent?.status === "blocked") return "blocked";
  if (raw === "error" || raw === "failed" || raw === "shell") return "broken";
  if (fallback === "startup" && (!raw || raw === "live")) return "startup";
  return chatState(agent?.status ?? raw ?? fallback ?? t?.state);
}

// The repo a session works in: a worktree under <repo>/.claude/worktrees or ~/.herdr/worktrees/<repo> names its repo;
// a bot's own home is "봇 홈", never a guess.
export function repoOf(path, home) {
  if (!path) return null;
  const p = String(path).replace(/\/+$/, "");
  if (home && (p === home || p.startsWith(home + "/"))) return "봇 홈";
  const herdr = /\/\.herdr\/worktrees\/([^/]+)/.exec(p);
  if (herdr) return herdr[1];
  const base = /^(.*?)\/\.claude\/worktrees(?:\/|$)/.exec(p)?.[1] ?? p;
  return base.split("/").pop() || null;
}

export function botRows(bots, agents, terminals, registry, term, needs, autos, botHome, tasks = [], updates = []) {
  const byId = new Map(terminals.map(t => [t.address, t]));
  const panes = new Map(agents.map(a => [a.address, a]));
  const owners = new Map();
  const folders = new Map(bots.map(b => [botHome + "/" + b.name, b.name]));
  const workers = new Map();
  for (const b of bots) {
    for (const c of [...Object.values(b.chats ?? {}), ...(b.sessions ?? []), ...(b.conversations ?? [])]) {
      if (c.terminal) owners.set(term(c.terminal), b.name);
    }
  }
  for (const [name, w] of Object.entries(registry ?? {})) {
    if (!w?.terminal) continue;
    const address = w.on && !w.terminal.includes("/") ? w.on + "/" + w.terminal : w.terminal;
    const id = term(address);
    const t = byId.get(id);
    const owner = t?.labels?.["hb.worker"] ?? t?.name;
    if (t?.state !== "live" || (owner && owner !== name) || t.labels?.["hb.bot"]) continue;
    workers.set(id, { id, name, ticket:w.ticket, runId:w.runId, bot: w.bot, repo: w.repo, path: w.worktree, space: panes.get(id)?.space,
      since: panes.get(id)?.since ?? t.status_ms, started: Math.max(Date.parse(w.ts) || 0, t.created_ms || 0) });
  }

  return new Map(bots.map(b => {
    const chats = b.chats ?? {};
    const tabs = new Set();
    const rows = new Map();
    function add(id, worker, fallback) {
      const t = byId.get(id), agent = panes.get(id);
      if (t ? t.state !== "live" : !agent) return;
      const owner = t?.labels?.["hb.bot"] || (!id.includes("/") && folders.get(t?.cwd)) || owners.get(id);
      if (!worker && (t?.labels?.["hb.worker"] || (owner && owner !== b.name))) return;
      let state = activity(t, agent, fallback);
      if (worker) {
        worker = workerDetails({ ...worker, state }, tasks, updates, term, autos);
        state = worker.state;
      }
      if (state === "down") return;
      rows.set(id, { id, state, worker, focused: !!agent?.focused, pane: !!agent,
        name: worker?.name || agent?.pane_name || agent?.title || t?.name || id,
        path: worker?.path || t?.cwd || worker?.repo || null, repo: repoOf(worker?.repo || t?.cwd, botHome) });
    }
    for (const c of [...Object.values(chats), ...(b.sessions ?? []), ...(b.conversations ?? [])]) {
      const id = c.terminal && term(c.terminal);
      if (id && !workers.has(id) && !rows.has(id)) add(id, false, c.status ?? c.state);
      // The tab survives when its registered chat exits with other panes open.
      const tab = (rows.has(id) && panes.get(id)?.tab) || (c.tab && term(c.tab));
      if (tab) tabs.add(tab);
    }
    for (const [id, a] of panes) {
      if (rows.has(id) || workers.has(id)) continue;
      const t = byId.get(id), labels = t?.labels;
      if (labels?.["hb.worker"]) continue;
      const ownFolder = botHome && !id.includes("/") && folders.get(t?.cwd) === b.name;
      if (labels?.["hb.bot"] === b.name || ownFolder || tabs.has(a.tab)) add(id, false);
    }
    for (const [id, worker] of workers) {
      if (worker.bot === b.name) add(id, worker);
    }

    const all = [...rows.values()];
    const local = all.filter(r => !r.worker);
    const working = all.filter(r => r.state === "working").length;
    const running = all.filter(r => r.worker && r.state === "working").length;
    const auto = isAutomationBot(b) ? automationState(autos) : null;
    const home = chats.home?.terminal && local.find(r => r.id === term(chats.home.terminal));
    // Worker activity contributes to the summary, but only a conversation can open from the bot row.
    const session = local.find(r => r.focused) ?? home ?? local[0];
    let state = order.find(s => all.some(r => r.state === s)) ?? "down";
    const waiting = (state === "idle" || state === "done") && all.find(r => r.worker?.resume);
    if (waiting) state = "idle";
    const activityRow = waiting || all.find(r => r.state === state && r.focused) || all.find(r => r.state === state);
    let label = waiting?.worker?.resume;
    if (needs.some(n => n.from === b.name)) {
      state = "blocked";
      label = "결정 대기";
    } else if (state === "blocked") {
      label = "확인 필요";
    } else if (b.error || state === "broken") {
      state = "broken";
    } else if (auto?.down || auto?.failed.length) {
      state = "broken";
      label = auto.down ? "예약 중단" : "실패 " + auto.failed.length + "건";
    } else if (auto?.busy.length && state !== "paused") {
      state = "working";
      label = "자동화 " + auto.busy.length + "건 실행 중";
    }
    if (working && state !== "working") {
      label = (label ?? (state === "paused" ? "중단" : "오류")) + " · 진행 " + working;
    } else if (working > 1) label = "진행 " + working;
    const active = activityRow ? [activityRow] : [];
    return [b.name, { state, label, running, auto, terminal: session?.id, active,
      workerTarget: activityRow?.worker?.name, peek: !!session && !session.pane,
      jobs: all.filter(r => r.worker).map(r => r.worker),
      // Every live session but the home chat: helper panes in its tab and its workers, idle ones too.
      subs: all.filter(r => r.id !== home?.id).map(({ id, state, name, worker, focused, pane, path, repo }) => ({ id, state, name, worker: !!worker, resume: worker?.resume, focused, pane, path, repo })),
      homeSession: home,
      homeMissing: !!chats.home && !home && all.length > 0, chatIds: local.map(r => r.id),
      focused: !!session?.focused, colors: BOT_COLORS[state] }];
  }));
}

// Each open question once: under the bot that asked it, else (unknown asker) in the top list.
export function needsByBot(needs, bots) {
  const names = new Set(bots.map(b => b.name)), byBot = new Map(), loose = [];
  for (const n of needs ?? []) {
    if (!names.has(n.from)) { loose.push(n); continue; }
    if (!byBot.has(n.from)) byBot.set(n.from, []);
    byBot.get(n.from).push(n);
  }
  return { byBot, loose };
}
