import { div } from "gpui-kit";
import { shared } from "herdr";
import { alpha } from "./color.js";
import { serviceName } from "./service.js";

const states = {
  working: ["진행 중", "working"], blocked: ["응답 필요", "blocked"], done: ["완료", "done"],
  idle: ["대기", "muted"], paused: ["중단", "blocked"], error: ["오류", "ansi1"],
};
export function workBadge(t, state, id) {
  const [label, tone] = states[state] ?? ["확인 중", "muted"];
  const color = t[tone] ?? t.foreground;
  return div().when(Boolean(id), el => el.id(id)).flex_none().px(7).py(3).rounded(6)
    .text_size(12).font_semibold().whitespace_nowrap().text_color(color).bg(alpha(color, "1c"))
    .role("status").accessibility_label(label).child(label);
}

// Terminal titles can be process command lines. Only use a conversation title from a known client.
export function workText(value) {
  if (typeof value !== "string" || /[\r\n\x00-\x1f]|(?:^|\s)(?:--?\w|[~/.]*\/)|[\\@=;`$]|\b(?:agy|antigravity|bash|zsh|ssh|env|node|npx|sudo)\s/i.test(value)) return "";
  return value.trim().slice(0, 100);
}

export function workSnapshot(list, panes, all, spaces, facts, now) {
  const jobs = new Map((shared("xforce.spaceJobs") ?? []).map(j => [j.id, j]));
  const attached = new Map(panes.map(p => [p.terminal, p]));
  const tab = new Map(spaces.flatMap(s => s.tabs.map(t => [t.id,t])));
  // Sessions of the Mac the bots live on count as this window's own ("office/" on the other Mac).
  const machine = shared("xforce.machine"), host = machine ? machine + "/" : "";
  const names = new Map(), cleaned = new Map();
  const sanitize = name => {
    if (!cleaned.has(name)) cleaned.set(name, workText(name).replace(/^[^\p{L}\p{N}]+/u, "").trim());
    return cleaned.get(name);
  };
  for (const a of list) {
    const term = all.get(a.address), p = attached.get(a.address), item = facts.get(a.address);
    const report = jobs.get(a.address);
    const job = report && (!report.space || report.space === a.space) ? report : null;
    const worker = job?.kind === "worker";
    const project = serviceName(a.space_name)?.split(" · ")[0];
    const folder = (p?.cwd || term?.cwd || "").split("/").pop();
    const excluded = [a.space_name, project, folder, a.address, a.program?.name, a.app];
    const title = name => {
      if (!name) return "";
      const clean = sanitize(name);
      return !clean || excluded.includes(clean) || /^(?:\d+$|(?:log|update|report|check|read) hb |hb task |codex[ ·]|claude[ ·])/i.test(clean) ? "" : clean;
    };
    const local = a.address.startsWith(host) && !a.address.slice(host.length).includes("/") && /^(codex|claude|claude-code)$/i.test(a.app || a.program?.key);
    const conversation = local && title((a.title || p?.title || "").split(/\s+\|\s+/)[0]);
    const named = tab.get(a.tab);
    const workerName = worker && workText(job.name);
    const pane = title(a.pane_name || p?.name);
    const custom = named?.named && title(named.name);
    const name = (pane !== workerName && pane) || (worker && title(job.title)) || conversation ||
      (custom !== workerName && custom) || (job && title(job.title)) || workerName ||
      [a.program?.name || "에이전트", a.address].join(" · ");
    const sameTurn = worker && a.since > 0 && job.since === a.since;
    const quiet = ["done","idle"].includes(a.status);
    let state = a.status;
    if (term?.status === "error") state = "error";
    else if (quiet && sameTurn) {
      state = ({ paused:"paused", broken:"error", blocked:"blocked", done:"done" })[job.state] || state;
    }
    const fresh = state === "working" && sameTurn && job.state === "working" && job.updatedAt >= a.since && job.updatedAt <= now;
    const phase = fresh && workText(job.phase);
    const terminalPhase = phase && /완료|중단|종료|오류|실패|확인 요청/.test(phase);
    const stage = !terminalPhase && phase;
    const fraction = fresh && /^(\d+)\/([1-9]\d*)$/.exec(job.progress);
    const valid = fresh && (/^(?:\d{1,2}%|100%)$/.test(job.progress) || (fraction && +fraction[1] <= +fraction[2]));
    const progress = valid && !terminalPhase && job.progress;
    const branch = workText(p?.branch);
    const childRequest = item.status === "blocked" && item.own !== "blocked";
    // "done" is an unread reply. It does not mean a paused task succeeded.
    const session = state !== a.status && quiet && (a.status === "idle" ? "세션 대기" : "새 응답");
    const hint = [childRequest && "하위 응답 필요", session,
      stage, progress, workerName && workerName !== name && workerName, branch && branch !== name && branch !== workerName && branch];
    const detail = hint.filter(Boolean).join(" · ") || [a.program?.name, a.address].filter(Boolean).join(" · ");
    item.work = { state, name, detail: detail === name ? (worker ? "작업자" : "직접 연 대화") : detail };
    item.rank = ({blocked:4, error:6, paused:5, working:2, done:3, idle:1})[state] ?? 1;
    const key = a.space + "\n" + name;
    if (!worker && names.has(key)) {
      const first = names.get(key);
      first.work.name = name + " · " + first.address;
      item.work.name += " · " + a.address;
    } else names.set(key, {work:item.work, address:a.address});
  }
}
