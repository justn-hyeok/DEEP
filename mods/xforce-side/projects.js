// orca-side's 프로젝트 section: projects, the way Orca lists them: one header per git repository (a plain folder is its own
// one-row project), and under it its workspaces: every open space of that repo (main checkout or worktree) and every
// hb worker's worktree, open or not. Bot homes stay out (orca-side's 봇 section has them).
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, spaces, agents, run, home, settings, window, setShared } from "herdr";

// ---- kept in step with herdr-board/common.js (a mod cannot import another mod's files) ----
const SIZE = { name: 13, sub: 11.5, head: 11.5 };
const POLL_MS = 5000;
const AGENT = { blocked: ["⚑", "결정 필요", "blocked"], working: ["●", "일하는 중", "working"], done: ["✔", "완료", "done"], idle: ["○", "대기", "idle"] };
export const botLabel = (bot) =>
  (typeof bot?.displayName === "string" && bot.displayName.trim()) || bot?.name;
export const botRef = (bots, id) => botLabel(bots.find(b => b.name === id)) || id;

const errText = (e) => (e instanceof Error ? e.message : String(e));
const base = (path) => (path ?? "").replace(/\/+$/, "").split("/").pop() || path;

/** A folder's project key, the same rule as hb tickets' --project from herdr-board: the repo's main checkout, else the folder. */
async function folderRoot(folder, machine) {
  if (!folder) return null;
  try {
    const r = await exec("git", ["-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"], { on: machine, timeout: 5000 });
    const dir = r.stdout.trim();
    if (r.code === 0 && dir) return dir.endsWith("/.git") ? dir.slice(0, -5) : dir;
  } catch {}
  return folder.replace(/\/+$/, "") || null;
}

async function fillRoots(roots) {
  for (const s of spaces()) {
    if (roots[s.id]?.folder === s.folder) continue;
    roots[s.id] = { folder: s.folder, root: await folderRoot(s.folder, s.machine) };
  }
}

/** herdr-board's project page as a tab in that space, reusing an open one. */
function openProject(s, root) {
  const tab = s?.tabs.find((tb) => tb.name === "프로젝트");
  if (tab) return run("tab.select", { id: tab.id });
  run("tab.new", { ...(s ? { space: s.id } : {}), name: "프로젝트", mod: "herdr-board", props: { screen: "project", space: s?.id ?? null, root } });
}

function button(t, id, label, onClick, opts = {}) {
  const { primary, busy } = opts;
  return h_flex().id(id).h(28).px(10).flex_none().items_center().rounded(6).border(1)
    .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_size(SIZE.sub + 0.5).font_medium().text_color(primary ? t.solid_foreground : t.foreground)
    .cursor_pointer().hover((s) => s.opacity(0.88))
    .on_click((e, cx) => { if (!busy) onClick(e, cx); }).child(busy ? `… ${label}` : label);
}
// ---- end of the shared part ----

const BRANCH_RE = /^[A-Za-z0-9._][A-Za-z0-9._\/-]*$/;
const norm = (p) => (p ?? "").replace(/\/+$/, "");
// Click the dot to cycle project colors.
const PALETTE = ["#4f8ff7", "#f2b33d", "#e5534b", "#3fb950", "#b083f0", "#39c5cf", "#f778ba", "#a0a0a0"];
const clip = (id, text) => div().id(id).min_w(0).truncate().tooltip(text).child(text);

/** Projects in sidebar order: spaces' order first, worker-only repos after. Pure, so it is easy to check. */
export function groupProjects(shown, roots, workers) {
  const out = new Map();
  const get = (root) => { if (!out.has(root)) out.set(root, { root, spaces: [], workers: [] }); return out.get(root); };
  for (const s of shown) if (roots[s.id]?.root) get(roots[s.id].root).spaces.push(s);
  for (const w of workers) {
    const p = get(norm(w.repo));
    const open = p.spaces.find((s) => norm(s.folder) === norm(w.worktree) || s.folder.startsWith(norm(w.worktree) + "/"));
    if (open) open.worker = w; else p.workers.push(w);
  }
  for (const p of out.values()) p.spaces.sort((a, b) => (norm(b.folder) === p.root) - (norm(a.folder) === p.root));
  return [...out.values()];
}

export class Projects {
  /** hb: the sidebar's own `hb <args> --json` call. */
  constructor(hb, cfg) {
    Object.assign(this, { hb, cfg, roots: {}, workers: [], tasks: [], bots: [], error: null, adding: null, busy: false });
    try { this.collapsed = new Set(JSON.parse(localStorage.getItem("collapsed") ?? "[]")); } catch { this.collapsed = new Set(); }
    try { this.colors = JSON.parse(localStorage.getItem("colors") ?? "{}") ?? {}; } catch { this.colors = {}; }
    setShared("xforce.colors", this.colors); // the top bar paints the current project's dot
    this.branch = InputState.new({ placeholder: "새 브랜치 이름" });
    this.branch.on("submit", (_e, cx) => this.addWorktree(cx));
  }

  start(cx) {
    this.load(cx);
    cx.timer.every(POLL_MS, (cx) => { if (window()?.visible !== false) this.load(cx); });
  }

  async load(cx) {
    try {
      const [workers, tasks, bots] = await Promise.all([
        this.hb(["worker-list"]), this.hb(["task", "list"]), this.hb(["bot", "list"])]);
      Object.assign(this, { workers, tasks, bots, error: null });
    } catch (e) { this.error = errText(e); }
    await fillRoots(this.roots);
    cx.notify();
  }

  // Same rule as orca-side: a space in the hb home, or holding a bot chat's tab, is a bot space.
  inHome(path) {
    const h = norm(this.cfg.home);
    return norm(path) === h || norm(path).startsWith(h + "/");
  }

  isBotSpace(s) {
    const tabs = new Set(this.bots.flatMap((b) => Object.values(b.chats || {}).map((c) => c.tab).filter(Boolean)));
    return this.inHome(s.folder) || this.inHome(this.roots[s.id]?.root ?? "") || s.tabs.some((tb) => tabs.has(tb.id));
  }

  toggle(cx, root) {
    if (this.collapsed.has(root)) this.collapsed.delete(root); else this.collapsed.add(root);
    try { localStorage.setItem("collapsed", JSON.stringify([...this.collapsed])); } catch {}
    cx.notify();
  }

  /** Next color for a project; after the last one, no color. */
  cycleColor(cx, root) {
    const i = PALETTE.indexOf(this.colors[root]) + 1;
    if (i >= PALETTE.length) delete this.colors[root]; else this.colors[root] = PALETTE[i];
    try { localStorage.setItem("colors", JSON.stringify(this.colors)); } catch {}
    setShared("xforce.colors", { ...this.colors });
    cx.notify();
  }

  startAdd(cx, root) {
    this.adding = this.adding === root ? null : root;
    this.error = null;
    this.branch.set_value("");
    if (this.adding) this.branch.focus();
    cx.notify();
  }

  /** Where a worktree for branch br of repo root goes: under Herdr's own worktree folder. */
  target(br, root = this.adding) {
    const dir = String(settings().worktrees?.directory ?? "~/.herdr/worktrees").replace(/^~(?=\/|$)/, home());
    return `${norm(dir)}/${base(root)}/${br}`;
  }

  /** "+": a new git worktree on a new branch, where Herdr's own worktree menu puts them, shown as a new space. */
  async addWorktree(cx) {
    const root = this.adding, br = this.branch.value().trim();
    if (!root || this.busy) return;
    if (!BRANCH_RE.test(br) || br.includes("..")) { this.error = "브랜치 이름: 영문·숫자·. _ - / 만"; return cx.notify(); }
    const path = this.target(br, root);
    this.busy = true;
    cx.notify();
    try {
      const r = await exec("git", ["-C", root, "worktree", "add", "-b", br, path], { timeout: 60000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "git worktree add 실패");
      run("space.new", { folder: path, name: br });
      this.adding = null;
    } catch (e) { this.error = errText(e); }
    this.busy = false;
    await this.load(cx);
  }

  /** The section alone (header and projects), for a sidebar that scrolls it with its other sections. */
  section(t) {
    const shown = spaces().filter((s) => !this.isBotSpace(s));
    const list = groupProjects(shown, this.roots, this.workers.filter((w) => w.repo && !this.inHome(w.repo)));
    const unknown = shown.filter((s) => !this.roots[s.id]?.root).length; // roots still loading
    return v_flex()
      .child(h_flex().h(31).pl(16).pr(10).items_center().gap(5)
        .child(div().text_size(SIZE.head).font_medium().text_color(t.dim).child("프로젝트"))
        .child(div().text_size(11).text_color(t.dim).child(String(list.length)))
        .child(div().flex_1())
        .child(div().id("space-new").size(26).rounded(6).flex().items_center().justify_center()
          .text_size(14).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("새 스페이스 만들기 (지금 터미널의 폴더에서)")
          .on_click(() => run("space.new")).child("+")))
      .when(Boolean(this.error), (el) => el.child(div().mx(12).text_size(SIZE.sub).text_color(t.blocked).child(`✕ ${this.error}`)))
      .when(!this.error && !list.length, el => el.child(div().mx(16).py(8).text_size(SIZE.sub).text_color(t.muted).child(unknown ? "… 프로젝트 확인 중" : "○ 열린 프로젝트 없음")))
      .children(list.map((p) => this.project(t, p)));
  }

  project(t, p) {
    const asks = this.tasks.filter((k) => k.project === p.root && k.needs_you).length;
    const count = p.spaces.length + p.workers.length;
    const name = base(p.root);
    // One workspace and no worker: one row (selects the space; 개요 opens the project page).
    if (count === 1 && p.spaces.length === 1) return this.oneRow(t, p, p.spaces[0], name, asks);
    const open = !this.collapsed.has(p.root);
    return v_flex().gap(4)
      .child(h_flex().id(`proj-${p.root}`).min_h(30).mx(8).px(8).gap(6).items_center().rounded(8)
        .hover((s) => s.bg(t.hover))
        .child(div().id(`proj-fold-${p.root}`).w(16).flex_none().text_size(SIZE.sub).text_color(t.muted).cursor_pointer()
          .tooltip(open ? "워크스페이스 접기" : "워크스페이스 펼치기")
          .on_click((_e, cx) => this.toggle(cx, p.root)).child(open ? "▾" : "▸"))
        .child(h_flex().id(`proj-open-${p.root}`).flex_1().min_w(0).gap(8).items_center().cursor_pointer()
          .tooltip("프로젝트 화면 열기 (워크트리·터미널·티켓)")
          .on_click(() => openProject(p.spaces[0], p.root))
          .child(this.badge(t, p.root))
          .child(div().flex_1().min_w(0).text_size(SIZE.name).text_color(t.foreground).child(name))
          .child(div().flex_none().text_size(SIZE.sub).text_color(t.muted).child(`${count}곳`)))
        .when(asks > 0, (el) => el.child(this.asks(t, asks, p.root)))
        .child(this.plus(t, p.root)))
      .when(this.adding === p.root, (el) => el.child(this.addForm(t, p.root, name)))
      .when(open, (el) => el
        .children(p.spaces.map((s) => this.spaceRow(t, s, p.root, p.spaces.length > 1)))
        .children(p.workers.map((w) => this.workerRow(t, w))));
  }

  badge(t, root) {
    const color = this.colors[root];
    return h_flex().id(`proj-color-${root}`).size(18).flex_none().rounded(5).items_center().justify_center()
      .hover(el => el.bg(t.hover))
      .child(div().size(7).rounded(4).bg(color ?? t.dim))
      .cursor_pointer().tooltip("눌러서 프로젝트 색 바꾸기")
      .on_click((_e, cx) => { cx.stop_propagation(); this.cycleColor(cx, root); });
  }

  asks(t, n, root) {
    return div().id(`asks-${root}`).flex_none().text_size(SIZE.sub).font_semibold().text_color(t.blocked)
      .tooltip(`이 프로젝트에서 결정할 티켓 ${n}개`).child(`⚑ 결정 ${n}`);
  }

  plus(t, root) {
    return div().id(`proj-add-${root}`).size(24).flex_none().rounded(5).flex().items_center().justify_center()
      .text_size(SIZE.name).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.selected).text_color(t.foreground))
      .tooltip("새 워크트리 만들기 (이 레포에 브랜치와 폴더를 실제로 만듦, 이름을 적고 확인해야 만들어짐)")
      .on_click((_e, cx) => { cx.stop_propagation(); this.startAdd(cx, root); }).child("+");
  }

  addForm(t, root, name) {
    return v_flex().mx(14).my(4).gap(6)
      .child(div().text_size(SIZE.sub).text_color(t.foreground).child(`새 워크트리 만들기 · ${name}`))
      .child(div().text_size(SIZE.sub).text_color(t.muted).child(`이 레포에 새 브랜치와 폴더(${this.target("<브랜치>", root).replace(home(), "~")})를 실제로 만들어요. 이름을 적고 만들기를 눌러야 생겨요.`))
      .child(Input.new(this.branch).px(10).py(6).rounded(8).border(1).border_color(t.input).bg(t.background)
        .text_size(SIZE.name - 1).text_color(t.foreground))
      .child(h_flex().gap(6).justify_end()
        .child(button(t, "proj-add-cancel", "취소", (_e, cx) => this.startAdd(cx, root)))
        .child(button(t, "proj-add-ok", "워크트리 만들기", (_e, cx) => this.addWorktree(cx), { primary: true, busy: this.busy })));
  }

  /** The agents in a space, as "● 일하는 중 · Claude Code" lines (at most four). */
  agentLines(t, s) {
    const mine = agents().filter((a) => a.space === s.id);
    return [...mine.slice(0, 4).map((a) => {
      const [g, word] = AGENT[a.status] ?? ["?", "상태 미상"];
      return h_flex().items_center().gap(8).text_color(t.foreground)
        .child(div().flex_none().h(18).text_color(t.muted).text_size(SIZE.sub).child(`${g} ${word}`))
        .child(clip(`al-${a.address}`, a.pane_name || a.program?.name || a.app || "agent").flex_1().text_size(12.5));
    }), ...(mine.length > 4 ? [div().text_size(SIZE.sub).text_color(t.muted).child(`… 에이전트 ${mine.length - 4}개 더`)] : [])];
  }

  oneRow(t, p, s, name, asks) {
    const needs = s.status === "blocked";
    return v_flex().child(v_flex().id(`ws-${s.id}`).mx(8).px(8).py(4).gap(2).rounded(7)
      .when(s.active, (el) => el.bg(t.selected))
      .hover((x) => x.bg(s.active ? t.selected : t.hover)).cursor_pointer()
      .on_click(() => run("space.select", { id: s.id }))
      .child(h_flex().gap(8).items_center()
        .child(this.badge(t, p.root))
        .child(clip(`ws-name-${s.id}`, s.name).flex_1().text_size(SIZE.name).text_color(t.foreground))
        .when(asks > 0, (el) => el.child(this.asks(t, asks, p.root)))
        .child(h_flex().id(`proj-page-${p.root}`).h(26).px(8).flex_none().rounded(6).items_center()
          .text_size(SIZE.sub).text_color(t.muted).cursor_pointer().hover((x) => x.bg(t.hover))
          .tooltip("프로젝트 화면 열기 (워크트리·터미널·티켓)")
          .on_click((_e, cx) => { cx.stop_propagation(); openProject(s, p.root); }).child("개요"))
        .child(this.plus(t, p.root)))
      .when(Boolean(s.branch) || needs, (el) => el.child(h_flex().pl(26).gap(8).items_center()
        .child(clip(`br-${s.id}`, s.branch ? `⎇ ${s.branch}` : "").flex_1().text_size(SIZE.sub).text_color(t.muted))
        .when(needs, (el) => el.child(div().flex_none().text_size(SIZE.sub).font_semibold().text_color(t.blocked).child("⚑ 너 필요함")))))
      .children(this.agentLines(t, s).map((l) => l.pl(26))))
      .when(this.adding === p.root, (el) => el.child(this.addForm(t, p.root, name)));
  }

  spaceRow(t, s, root, siblings) {
    const needs = s.status === "blocked";
    const sub = [s.branch ? `⎇ ${s.branch}` : null, siblings && norm(s.folder) === root ? "본 폴더" : null,
      s.worker ? `워커 ${s.worker.name}` : null].filter(Boolean).join(" · ");
    return v_flex().id(`ws-${s.id}`).mx(8).pl(30).pr(8).py(4).gap(2).rounded(7)
      .when(s.active, (el) => el.bg(t.selected))
      .hover((x) => x.bg(s.active ? t.selected : t.hover)).cursor_pointer()
      .on_click(() => run("space.select", { id: s.id }))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(SIZE.name - 0.5).when(s.active, (el) => el.font_semibold())
          .text_color(t.foreground).child(s.name))
        .when(needs, (el) => el.child(div().flex_none().text_size(SIZE.sub).font_semibold().text_color(t.blocked).child("⚑ 너 필요함"))))
      .when(Boolean(sub), (el) => el.child(clip(`sub-${s.id}`, sub).text_size(SIZE.sub).text_color(t.muted)))
      .children(this.agentLines(t, s));
  }

  workerRow(t, w) {
    const [g, word, c] = AGENT[w.state] ?? ["✕", w.state === "gone" ? "꺼짐" : w.state ?? "?", "dim"];
    return v_flex().mx(8).pl(30).pr(8).py(4).gap(2).rounded(7)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(SIZE.name - 0.5).text_color(t.foreground).child(w.name))
        .child(div().flex_none().text_size(SIZE.sub).text_color(t.muted).child("◌ 안 열림")))
      .child(clip(`wb-${w.name}`, `⎇ ${w.branch} · ${botRef(this.bots, w.bot)}의 워커`).text_size(SIZE.sub).text_color(t.muted))
      .child(div().text_size(SIZE.sub).text_color(t[c] ?? t.muted).child(`${g} ${word}`));
  }
}
