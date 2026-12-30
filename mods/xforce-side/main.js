import { isAutomationBot, orderedBots, dropPosition } from "./bot-order.js";
import { sidebarData, coalesce } from "./sidebar-data.js";
import { loadNeedBody } from "./need-body.js";
import { sessionTitles } from "./session-title.js";
import { openConversation, conversationLabel } from "./conversations.js";
// orca-side: one sidebar in the Orca style. Top to bottom: 결정 대기 (deep needs-you not tied to a ticket), 봇 (deep bot list),
// 프로젝트 (herdr-board's repo tree), 에이전트 (non-bot agents by state), 예약 (deep automations), 최근 활동 (deep task recent).
// Tickets live in the right panel (herdr-board). Only clicks change deep state or move focus.
import { purpose, savePurpose } from "./purpose.js";
import { botColors, botRequest, roleOf } from "./bot-form.js";
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Avatar, AvatarImage, AvatarFallback, InputState, Input, Popup } from "gpui-base";
import { props, exec, hc, focused, home, appHome, readTextFile, watchFolder, theme, run, checking, spaces, agents, terminals, setAgentOrder, window, shared, setShared, layout, settings } from "herdr";
import { Projects, botLabel, botRef } from "./projects.js";
import * as fs from "fs/promises";
import { linkedTicket, jobUpdates, spaceJobs } from "./jobs.js";
import { botRows, needsByBot, automationResult } from "./bot-status.js";
import { sameSource, requestArgs, targetView } from "./split.js";
import { serviceName } from "./service.js";

const MOD = "mods/xforce-side";
const POLL_MS = 5000; // bot terminal states change without touching hb's files
const BOT_ORDER = "xforce.botOrder"; // bot names in the order the user dragged them to

// Every state has a symbol and a word; color only repeats them (weak color vision).
const STATE = {
  blocked: ["⚑", "확인 필요", "blocked"],
  startup: ["◷", "시작 중", "muted"],
  working: ["●", "일하는 중", "working"],
  done: ["✔", "완료", "done"],
  idle: ["○", "대기", "idle"],
  down: ["–", "꺼짐", "dim"],
  broken: ["✕", "오류", "blocked"],
  paused: ["‖", "중단", "blocked"], // a worker that ended on a 중단 보고 (jobs.js), as Agents shows it
};
const ORDER = ["blocked", "working", "done", "idle"];

// deep engines and the process names Herdr may report for them, as people say them.
const ENGINE = { claude: "Claude Code", codex: "Codex", agy: "Antigravity" };
const engineName = (x) => ENGINE[x] ?? x;

const SIZE = { name: 13, sub: 11.5, head: 11.5 };

/** @param {number} ms */
function ago(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 1) return "방금";
  if (m < 60) return `${m}분`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}시간` : `${Math.floor(h / 24)}일`;
}

/** "2026-12-11T18:00:00+09:00" -> "18:00" */
const hhmm = (s) => /T(\d\d:\d\d)/.exec(s ?? "")?.[1] ?? String(s ?? "");

const letter = (name) => ([...name][0] ?? "?").toUpperCase();

// 최근 활동: deep task recent kinds (and the ticket log's own kinds) as symbol + word.
const KIND = {
  comment: ["✎", "댓글"], change: ["↻", "상태 변경"], status: ["↻", "상태 변경"],
  question: ["⚑", "질문"], gate: ["⚑", "질문"], ask: ["⚑", "질문"], answer: ["✔", "답"], resolved: ["✔", "답"],
};
const RECENT = 8;

// ---- kept in step with herdr-board/common.js openInPanel (a mod cannot import another mod's files) ----
const hasNode = (n, id) => Boolean(n) && (n.id === id || (n.children ?? []).some((c) => hasNode(c, id)));
/** The right ticket panel shows this ticket; n makes a repeat click count again. */
function openTicket(id) {
  setShared("herdr-board.go", { view: "ticket", id, n: Date.now() });
  if (hasNode(layout(), "tickets")) run("layout.show", { id: "tickets" });
}

const findNode = (n, id) => { if (!n) return null; if (n.id === id) return n; for (const c of n.children ?? []) { const r = findNode(c, id); if (r) return r; } return null; };

export default class OrcaSide extends View {
  init(_props, cx) {
    this.only = props()?.only ?? null; // "bots": just 결정 대기 and 봇, for a layout that has its own projects and agents (herdr-t3)
    this.tasks = [];
    this.bots = [];
    this.needs = [];
    this.autos = [];
    this.workerRegistry = {};
    this.transfers = [];
    this.splitting = new Set();
    this.loadVersion = 0;
    this.load = coalesce(cx => this.refresh(cx));
    this.titleCache = new Map();
    this.quick = [];
    this.quickOpen = false;
    this.quickState = new Map();
    this.recent = [];
    this.jobUpdates = [];
    this.reportsLoaded = new Set();
    this.error = null;
    this.busy = {}; // needs-you id -> choice being sent
    this.pick = {}; // needs-you id -> choice picked in the detail panel, not sent
    this.gateBody = new Map(); // gate id -> body (deep gate show), loaded when its detail opens
    this.detail = null; // { kind: "need" | "session", id, bot }
    this.drag = null; // bot row being dragged: { name, from, y0, moved, to }
    this.dragMoved = false; // the last press became a drag, so its click must not open the bot
    this.cfg = { home: home() + "/.agents/bots", hb_bin: "deep" };
    this.projects = null; // the 프로젝트 section, once the config is read
    this.avatars = new Set();
    this.adding = null; // engine picked in the bot form while it is open
    this.editing = null; // the bot the form changes; null makes a new one
    this.more = false;
    this.removing = false;
    this.note = null;
    this.creating = false;
    this.botName = InputState.new({ placeholder: "예: 비서" });
    this.botPurpose = InputState.new({ placeholder: "예: 아침마다 일정을 정리해 알려 주기" });
    this.botModel = InputState.new({ placeholder: "예: opus" });
    this.botFolder = InputState.new({ placeholder: "예: ~/Dev/my-app" });
    this.botPhoto = InputState.new({ placeholder: "예: ~/Pictures/bot.png" });
    this.botName.on("submit", () => this.botPurpose.focus());
    this.botPurpose.on("submit", (_e,cx) => this.saveBot(cx));
    if (checking()) {
      this.only = "bots";
      this.quickOpen = true;
      this.quick = [{ label: "상태 확인", skill: "/status" }, { label: "일일 정리", automation: "daily" }];
      this.quickState.set("daily", "… 실행 중");
      // Draw a question under a bot (with its ticket) and one from an unregistered asker.
      this.bots = [{ name: "helper", agent: "claude", chats: {} }];
      this.tasks = [{ id: "k1", title: "샘플 티켓", status: "doing", owner: "helper" }];
      this.needs = [{ id: "g1", from: "helper", title: "질문", options: ["예", "아니오"], task: "k1", age: "1m" },
        { id: "g2", from: "ghost", title: "미등록 질문", options: [], age: "2m" }];
      this.fly = { name: "helper", locked: true };
      this.detail = { kind: "need", id: "g1", bot: "helper" };
      this.pick.g1 = "예";
      this.gateBody.set("g1", "본문 첫 줄\n둘째 줄");
      return;
    }
    cx.spawn(async (cx) => {
      try { Object.assign(this.cfg, JSON.parse((await readTextFile(`${appHome()}/${MOD}/config.json`)) ?? "{}")); } catch {}
      if (Array.isArray(this.cfg.quick)) this.quick = this.cfg.quick.filter((q) =>
        typeof q?.label === "string" && q.label.trim() && (
          (q.automation == null && typeof q.skill === "string" && /^\/[^\s\x00-\x1f]+$/.test(q.skill)) ||
          (q.skill == null && typeof q.automation === "string" && /^[\w][\w.-]*$/.test(q.automation))));
      cx.notify();
      try { this.avatars = new Set((await fs.readdir(`${appHome()}/${MOD}/avatars`)).map((f) => f.replace(/\.png$/, ""))); } catch {}
      if (!this.only) {
        this.projects = new Projects((args) => this.hb(args), this.cfg);
        this.projects.start(cx);
      }
      await this.load(cx);
      cx.timer.every(POLL_MS, (cx) => { if (window()?.visible !== false) this.load(cx); });
      cx.timer.every(30000, (cx) => cx.notify()); // elapsed times
      cx.spawn(async (cx) => {
        for (;;) {
          try { await watchFolder(this.cfg.home); } catch { return; } // the timer still refreshes
          await cx.sleep(300);
          await this.load(cx);
        }
      });
    });
  }

  async hb(args, options) {
    const c = this.cfg;
    // env -u HB_BOT: the window acts as the user, never as a bot that happened to launch it
    const r = await exec("/usr/bin/env", ["-u", "HB_BOT", `HB_HOME=${c.home}`,
      c.hb_bin || "deep", ...args, "--json"], { ...options, on: c.machine ?? null });
    let env;
    try { env = JSON.parse(r.stdout); } catch { throw new Error(r.stderr.trim() || `deep ${args[0]}: no JSON`); }
    if (!env.ok) throw Object.assign(new Error(env.error), { result: env.data });
    return env.data;
  }

  // Recent activity is limited to 50 entries across all tickets. Backfill once
  // per live worker assignment when its last comment predates that window.
  async reports(activity, tasks, registry) {
    const updates = jobUpdates(activity, this.jobUpdates);
    const loaded = new Set(this.reportsLoaded), missing = new Map();
    const live = new Set(terminals().filter(t => t.state === "live").map(t => t.address));
    for (const [name, w] of Object.entries(registry)) {
      if (!w?.terminal) continue;
      const id = this.term(w.on && !w.terminal.includes("/") ? w.on + "/" + w.terminal : w.terminal);
      if (!live.has(id)) continue;
      const task = linkedTicket(tasks, [{ id, worker: { name, ticket:w.ticket, runId:w.runId } }], l => this.term(l), w.bot);
      if (!task?.id) continue;
      const key = [task.id, id, name, w.ts, w.runId].join(" ");
      if (loaded.has(key)) continue;
      if (updates.some(u => u.task === task.id && u.worker === name && (!w.runId || w.runId === u.runId) && u.at >= (Date.parse(w.ts) || 0))) {
        loaded.add(key);
        continue;
      }
      if (!missing.has(task.id)) missing.set(task.id, []);
      missing.get(task.id).push(key);
    }
    const extra = [];
    for (const [task, keys] of missing) {
      try {
        const detail = await this.hb(["task", "show", task]);
        for (const e of [...(detail.log ?? [])].reverse()) {
          if (e.kind === "comment") extra.push({ task, runId:e.runId, workerState:e.workerState, who: e.by, ts: e.ts, kind: e.kind, text: e.text });
        }
        for (const key of keys) loaded.add(key);
      } catch {} // Retry at the next normal refresh.
    }
    return { updates: jobUpdates(extra, updates), loaded };
  }

  async refresh(cx) {
    const version = ++this.loadVersion, opened = this.detail;
    try {
      // Access the small deep registry directly; worker-list also runs git status on every worktree.
      let registryError = null, workerRegistry = this.workerRegistry;
      try {
        const registry = await readTextFile(this.cfg.home + "/_workers.json", { on: this.cfg.machine ?? null });
        if (version !== this.loadVersion) return;
        if (registry !== this.registryText) {
          workerRegistry = JSON.parse(registry ?? "{}") ?? {};
          if (!this.cfg.machine) {
            const routes = {};
            for (const [name,w] of Object.entries(workerRegistry)) {
              if (!w?.terminal) continue;
              const {terminal,bot,repo,space,on,controller,split,source} = w;
              routes[name] = {terminal,bot,repo,space,on,controller,split,source};
            }
            const key = "hb.routes." + this.cfg.home, next = JSON.stringify(routes);
            if (shared(key) !== next) setShared(key, next);
          }
          this.workerRegistry = workerRegistry;
          this.registryText = registry;
        }
      } catch {
        registryError = "작업자 목록을 갱신하지 못했어요";
      }
      const {bots, needs, autos, tasks, recent: activity, transfers: rows} =
        await sidebarData(this.cfg,args => this.hb(args));
      if (version !== this.loadVersion) return;
      if (this.cfg.hb_bin) {
        if (rows) {
          this.transfers = rows.map(row=>this.localRow(row));
          if (!this.cfg.machine) for (const row of rows) {
            if (row.phase !== "waiting") continue;
            const source = terminals().find(t => sameSource(t,row.source));
            if (source && source.status !== "working") this.transfer(cx,source.address,row);
          }
        } else registryError = "분리 기록을 확인할 수 없습니다";
      }
      const { updates, loaded } = await this.reports(activity, tasks, workerRegistry);
      if (version !== this.loadVersion) return;
      this.jobUpdates = updates;
      this.reportsLoaded = loaded;
      if (!this.only) this.recent = (activity ?? []).slice(0, RECENT);
      this.syncBotTabs(bots);
      const d = this.detail; // opened from the top strip (render has no cx): fetch its body here
      const activeNeeds = new Set(needs.map(n => n.id));
      for (const id of this.gateBody.keys()) if (!activeNeeds.has(id)) this.gateBody.delete(id);
      if (d?.kind === "need") {
        await loadNeedBody(this.gateBody,needs.find(n => n.id === d.id),args => this.hb(args));
      }
      if (version !== this.loadVersion) return;
      const current = this.detail;
      if (current?.kind === "need" && !needs.some(n => n.id === current.id)) {
        // A poll started before opening or while sending cannot settle this popup.
        if (current !== opened || this.busy[current.id]) return;
        delete this.pick[current.id];
        this.closeDetail(cx);
      }
      await sessionTitles(bots,this.titleCache,(args,opts) => this.hb(args,opts));
      if (version !== this.loadVersion) return;
      Object.assign(this, { bots, needs, autos, tasks, workerRegistry, error: registryError });
    } catch (e) {
      if (version !== this.loadVersion) return;
      this.error = e instanceof Error ? e.message : String(e);
    }
    this.fit();
    cx.notify();
  }

  async answer(cx, item, choice) {
    const d = this.detail;
    if (d?.kind !== "need" || d.id !== item.id || this.busy[item.id] || !choice) return;
    this.busy[item.id] = choice;
    delete d.error;
    cx.notify();
    try { await this.hb(["answer", item.id, choice]); }
    catch (e) {
      d.error = String(e?.message || e || "답변 전송 실패");
    } finally {
      delete this.busy[item.id];
      ++this.loadVersion; // Discard polls started before the answer settled.
    }
    if (d.error) return cx.notify();
    if (this.detail !== d && this.detail?.kind === "need" && this.detail.id === item.id) return cx.notify();
    delete this.pick[item.id];
    this.needs = this.needs.filter(n => n.id !== item.id);
    if (this.detail !== d) return cx.notify();
    this.closeDetail(cx);
    await this.load(cx);
  }

  /** Bots-only block (herdr-t3): grow or shrink the layout block to its rows, so it never cuts a bot or leaves a gap. */
  fit() {
    if (this.only !== "bots") return;
    if (findNode(layout(), "tools")) return; // the tab measures what it drew (measured())
    const loose = needsByBot(this.needs, this.bots).loose.length;
    const autos = this.autos.length ? 24 + (this.autosOpen ? this.autos.length * 26 : 0) : 0;
    const quick = this.quick.length ? 24 + (this.quickOpen ? this.quick.length * 26 : 0) : 0;
    const px = 36 + this.bots.reduce((n,b) => n + 28 * (b.conversations ?? []).filter(s => s.unread).length,0) + Math.max(1, this.bots.length) * 53 + autos + quick + (this.adding ? (this.editing ? 226 : 250) + (this.more ? 262 : 0) : 0) + (this.note ? 28 : 0) + loose * 110 + 8;
    if (px === this.fitted) return;
    this.fitted = px;
    const stack = findNode(layout(), "tools"); // herdr-t3: bots·accounts·transcripts share one stack, one shown at a time
    if (stack && stack.active !== "bots") return;
    run("layout.resize", { id: stack ? "tools" : "bots", px });
  }

  /** The Korean name the runner was given (run.ts '<name>' …), else hb's slug. */
  autoLabel(a) { return /run\.ts '([^']+)'/.exec(a.cmd ?? "")?.[1] ?? a.name; }

  /** Cron as people say it, for the shapes our automations use; anything else stays as written. */
  autoWhen(s) {
    const DOW = { "1-5": "평일", mon: "월", tue: "화", wed: "수", thu: "목", fri: "금", sat: "토", sun: "일", "*": "매일" };
    let m = /^\*\/(\d+) \* \* \* \*$/.exec(s ?? "");
    if (m) return `${m[1]}분마다`;
    m = /^(\d+) ([\d,]+) \* \* (\S+)$/.exec(s ?? "");
    if (m && DOW[m[3]]) return `${DOW[m[3]]} ${m[2].split(",").map((h) => `${h}:${m[1].padStart(2, "0")}`).join("·")}`;
    return s;
  }

  async autoDo(cx, args) {
    this.autoBusy = args.join(" ");
    cx.notify();
    try { await this.hb(["automations", ...args]); } catch (e) { this.error = `자동화: ${e instanceof Error ? e.message : e}`; }
    this.autoBusy = null;
    await this.load(cx);
  }

  /** Expand the scheduler summary to inspect each run. */
  autoLines(t, health) {
    const { enabled: on, failed, pending, busy, next, down } = health;
    const line = h_flex().id("auto-line").ml(35).mr(8).px(6).h(22).gap(6).items_center().rounded(5).cursor_pointer()
      .text_size(SIZE.sub).text_color(t.muted).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.autosOpen = !this.autosOpen; this.fit(); cx.notify(); })
      .child(div().flex_none().child(this.autosOpen ? "▾" : "▸"))
      .child(div().flex_none().child(`⏱ 자동화 ${on.length}`))
      .when(Boolean(next && (failed.length || busy.length)), (el) => el.child(div().flex_1().min_w(0).truncate().child(`· 다음 ${hhmm(next.next)} ${this.autoLabel(next)}`)))
      .when(busy.length > 0, (el) => el.child(div().flex_none().text_color(t.foreground).child(`● 실행 ${busy.length}`)))
      .when(failed.length > 0, (el) => el.child(div().flex_none().font_semibold().text_color(t.blocked).child(`✕ 실패 ${failed.length}`)))
      .when(pending.length > 0, (el) => el.child(div().flex_none().text_color(t.blocked).child(`전달 확인 ${pending.length}`)))
      .when(Boolean(down), (el) => el.child(div().flex_none().font_semibold().text_color(t.blocked).child("✕ 데몬 꺼짐")));
    if (!this.autosOpen) return [line];
    const btn = (id, label, args) => div().id(id).flex_none().px(5).rounded(4).text_size(SIZE.sub - 0.5).text_color(t.muted)
      .cursor_pointer().hover((s) => s.bg(t.selected).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); if (!this.autoBusy) this.autoDo(cx, args); })
      .child(this.autoBusy === args.join(" ") ? "…" : label);
    return [line, ...this.autos.map((a) => {
      const [g, word] = automationResult(a.last), off = a.enabled === false;
      return h_flex().id(`auto-${a.name}`).ml(41).mr(8).px(6).h(24).gap(6).items_center().rounded(5).text_size(SIZE.sub)
        .text_color(off ? t.dim : t.foreground).hover((s) => s.bg(t.hover))
        .child(div().id(`auto-r-${a.name}`).flex_none().text_color(["✕", "!"].includes(g) ? t.blocked : t.muted).tooltip(word).child(a.to ? word : g))
        .child(div().flex_1().min_w(0).truncate().child(off ? `○ ${this.autoLabel(a)} (꺼짐)` : this.autoLabel(a)))
        .child(div().flex_none().text_color(t.muted).child(a.schedule ? this.autoWhen(a.schedule) + (off ? "" : " · " + hhmm(a.next)) : "이벤트 감지"))
        .child(btn(`auto-run-${a.name}`, "▶", ["run", a.name]))
        .child(btn(`auto-tog-${a.name}`, off ? "켜기" : "끄기", [off ? "enable" : "disable", a.name]));
    })];
  }

  launchSkill(cx, skill, newTab = false) {
    const focus = focused();
    const agent = agents().find((a) => a.address === focus?.terminal);
    const claude = agent?.program?.key === "claude" || ["claude", "claude-code"].includes(agent?.app);
    this.quickState.delete(skill);
    if (newTab || !claude) {
      run("tab.new", { space: focus?.space, argv: ["claude"], task: skill });
      return;
    }
    cx.spawn(async (cx) => {
      // hc send submits with Enter, including on machine-qualified addresses.
      const result = await hc(["send", agent.address, skill]).catch(() => null);
      if (result?.code !== 0) this.quickState.set(skill, "✕ 실패");
      cx.notify();
    });
  }

  launchAuto(cx, name) {
    if (this.quickState.get(name) === "… 실행 중") return;
    this.quickState.set(name, "… 실행 중");
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const run = await this.hb(["automations", "run", name], { timeout: 600000 });
        this.quickState.set(name, automationResult(run).join(" "));
      } catch (e) { this.quickState.set(name, e.result?.result ? automationResult(e.result).join(" ") : "✕ 실패"); }
      cx.notify();
    });
  }

  quickLines(t) {
    const line = h_flex().id("quick-line").ml(35).mr(8).px(6).h(22).gap(6).items_center().rounded(5).cursor_pointer()
      .text_size(SIZE.sub).text_color(t.muted).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.quickOpen = !this.quickOpen; this.fit(); cx.notify(); })
      .child(div().flex_none().child(this.quickOpen ? "▾" : "▸"))
      .child(div().flex_none().child("빠른 실행"));
    if (!this.quickOpen) return [line];
    return [line, ...this.quick.map((item, i) => {
      const state = this.quickState.get(item.skill ?? item.automation);
      return h_flex().id(`quick-${i}`).ml(41).mr(8).px(6).h(24).gap(6).items_center().rounded(5).cursor_pointer()
        .text_size(SIZE.sub).text_color(t.foreground).hover((s) => s.bg(t.hover))
        .tooltip(item.skill ?? "실행 결과는 예약에 지정한 봇의 채팅으로 갑니다.")
        .on_click((_e, cx) => item.skill ? this.launchSkill(cx, item.skill) : this.launchAuto(cx, item.automation))
        .child(div().flex_1().min_w(0).truncate().child(item.label))
        .when(Boolean(state), (el) => el.child(div().flex_none().text_color(state === "✕ 실패" ? t.blocked : t.muted).child(state)))
        .when(Boolean(item.skill), (el) => el.child(div().id(`quick-tab-${i}`).flex_none().px(5).rounded(4)
          .text_size(SIZE.sub).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.selected).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.launchSkill(cx, item.skill, true); })
          .child("새 탭")));
    })];
  }

  /** In the tools tab: size the shared stack to what was actually drawn (on_size_change is zoomed px; layouts are logical). */
  measured(size) {
    const st = findNode(layout(), "tools");
    if (!st || st.active !== "bots") return;
    const px = Math.ceil(size.height / (Number(settings()?.zoom) || 1)) + 2;
    if (px === this.fitted) return;
    this.fitted = px;
    run("layout.resize", { id: "tools", px });
  }

  openEdit(b,cx) {
    if (this.creating) return;
    this.fly=null;
    this.error=null;
    this.editing=b;
    this.adding=b.agent ?? "claude";
    this.more=false;
    this.removing=false;
    this.botName.set_value(botLabel(b));
    this.botPurpose.set_value(roleOf(this.cfg,b));
    this.botModel.set_value(b.model ?? "");
    this.botFolder.set_value(b.workdir ?? "");
    this.botPhoto.set_value("");
    this.botPurpose.focus();
    this.fit();
    cx.notify();
  }

  toggleAdd(cx) {
    if (this.creating) return;
    this.adding = this.adding ? null : "claude";
    this.editing=null;
    this.more=false;
    this.removing=false;
    this.note=null;
    if (this.error?.startsWith("봇")) this.error = null;
    for (const field of [this.botName,this.botPurpose,this.botModel,this.botFolder,this.botPhoto]) field.set_value("");
    if (this.adding) this.botName.focus();
    this.fit();
    cx.notify();
  }

  /** Makes a bot and starts it, or saves the open one. deep spells the id of a name like 비서. */
  async saveBot(cx) {
    if (!this.adding || this.creating) return;
    const was = this.editing;
    let request;
    try {
      const taken = this.botName.value().trim();
      // deep bot create changes a bot that exists, so a new one must never reach it with a name in use.
      if (this.bots.some((b) => b !== was && b.name !== was?.name && (b.name === taken || botLabel(b) === taken))) throw Error(`이름 ${taken}은 이미 있어요`);
      request = botRequest(was, { label: this.botName.value(), role: this.botPurpose.value(),
        agent: this.adding, model: this.botModel.value(), workdir: this.botFolder.value(), photo: this.botPhoto.value() }, home());
    } catch (e) { this.error = "봇 " + e.message; return cx.notify(); }
    this.creating = true;
    this.error = this.note = null;
    cx.notify();
    let step = was ? "봇 저장 실패 · " : "봇 만들기 실패 · ";
    try {
      const bot = request.args ? await this.hb(request.args) : was;
      // The job now lives with the bot; drop the note this Mac kept for it.
      if (was && purpose(this.cfg,was.name)) savePurpose(this.cfg,was.name,"");
      if (request.photo) {
        step = "봇은 저장했지만 사진을 넣지 못했어요 · ";
        await this.savePhoto(bot.name,request.photo);
      }
      this.creating = false;
      this.toggleAdd(cx);
      if (!was) {
        step = "봇은 만들었지만 켜지 못했어요 · ";
        this.creating = true;
        await this.load(cx);
        await this.hb(["bot", "up", bot.name]);
      } else if (bot.restart_needed) this.note = `${botLabel(bot)}: 껐다 켜면 새 설정으로 돌아요`;
    } catch (e) { this.error = step + (e instanceof Error ? e.message : String(e)); }
    this.creating = false;
    const failure = this.error;
    await this.load(cx);
    if (failure) this.error = failure;
    cx.notify();
  }

  async savePhoto(name, photo) {
    const dir = `${appHome()}/${MOD}/avatars`;
    await fs.mkdir(dir, { recursive: true });
    const r = await exec("/bin/cp", [photo, `${dir}/${name}.png`]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || photo);
    this.avatars.add(name);
  }

  /** deep keeps the folder in _trash, so deep bot restore brings it back. */
  async removeBot(cx) {
    const b = this.editing;
    if (!b || this.creating) return;
    if (!this.removing) { this.removing = true; return cx.notify(); }
    this.creating = true;
    cx.notify();
    let failure = null;
    try { await this.hb(["bot", "remove", b.name, "--force"]); }
    catch (e) { failure = "봇 지우기 실패 · " + (e instanceof Error ? e.message : String(e)); }
    this.creating = false;
    if (failure) this.error = failure;
    else {
      this.toggleAdd(cx);
      this.note = `${botLabel(b)} 지움 · 되살리기: deep bot restore ${b.name}`;
    }
    await this.load(cx);
    if (failure) this.error = failure;
    cx.notify();
  }

  async starterBots(cx) {
    if (this.creating) return;
    this.creating = true;
    this.error = null;
    cx.notify();
    let failure = null;
    try {
      for (const bot of await this.hb(["bot", "defaults"])) await this.hb(["bot", "up", bot.name]);
    } catch (e) { failure = "기본 봇 만들기 실패 · " + (e instanceof Error ? e.message : String(e)); }
    this.creating = false;
    await this.load(cx);
    if (failure) this.error = failure;
    cx.notify();
  }

  addBotForm(t) {
    const engine = ([k, label]) => {
      const on = this.adding === k;
      return h_flex().id(`bot-engine-${k}`).flex_1().min_w(0).h(30).px(6).gap(5).items_center().rounded(6).border(1)
        .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.background)
        .text_size(SIZE.sub - 0.5).text_color(on ? t.foreground : t.muted).cursor_pointer()
        .hover((s) => s.border_color(on ? t.accent : t.input))
        .on_click((_e, cx) => { if (this.adding !== k) this.botModel.set_value((k === this.editing?.agent && this.editing.model) || ""); this.adding = k; cx.notify(); })
        .child(div().flex_none().font_bold().text_color(on ? t.accent : t.dim).child(on ? "◉" : "○"))
        .child(div().min_w(0).truncate().when(on, (el) => el.font_semibold()).child(label));
    };
    const field = (label, input, bad) => v_flex().gap(4)
      .child(div().text_size(SIZE.sub).font_medium().text_color(t.foreground).child(label))
      .child(Input.new(input).h(32).px(10).rounded(6).border(1).border_color(bad ? t.blocked : t.input).bg(t.background)
        .text_size(SIZE.name - 1).text_color(t.foreground));
    const b = this.editing, err = this.error?.startsWith("봇") ? this.error : null;
    return v_flex().mx(8).mt(2).mb(6).p(10).gap(8).rounded(8).bg(t.surface).border(1).border_color(t.border)
      .child(div().text_size(SIZE.sub).font_semibold().text_color(t.foreground).child(b ? `${botLabel(b)} 고치기` : "새 봇"))
      .child(field("이름", this.botName, Boolean(err)))
      .child(field("무슨 일을 시킬까요?", this.botPurpose))
      .when(!b, (el) => el.child(div().text_size(SIZE.sub - 1).text_color(t.dim).child("켜지면 봇이 인사하고 모자란 것만 물어봐요")))
      .child(div().id("bot-more").py(2).text_size(SIZE.sub).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.more = !this.more; this.fit(); cx.notify(); }).child(this.more ? "▾ 더 보기" : "▸ 더 보기"))
      .when(this.more, (el) => el
        .child(v_flex().gap(4).child(div().text_size(SIZE.sub).font_medium().text_color(t.foreground).child("엔진"))
          .child(h_flex().gap(4).children(Object.entries(ENGINE).map(engine))))
        .child(field("모델 · 비우면 기본", this.botModel))
        .child(field("작업 폴더", this.botFolder))
        .child(field("사진 · PNG 파일 경로", this.botPhoto)))
      .when(Boolean(err), (el) => el.child(div().text_size(SIZE.sub - 1).text_color(t.blocked).child(`✕ ${err}`)))
      .child(h_flex().gap(6).items_center().pt(2)
        .when(Boolean(b), (el) => el.child(h_flex().id("bot-remove").h(28).px(8).items_center().rounded(6).text_size(SIZE.sub).text_color(t.blocked)
          .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("대화와 기억은 휴지통 폴더에 남아 되살릴 수 있어요")
          .on_click((_e, cx) => this.removeBot(cx)).child(this.removing ? "정말 지우기" : "지우기")))
        .child(div().flex_1())
        .child(h_flex().id("bot-add-cancel").h(28).px(12).items_center().rounded(6).text_size(SIZE.sub).text_color(t.muted)
          .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.toggleAdd(cx)).child("취소"))
        .child(h_flex().id("bot-add-ok").h(28).px(14).items_center().rounded(6).bg(t.solid)
          .text_size(SIZE.sub).font_semibold().text_color(t.solid_foreground).cursor_pointer().hover((s) => s.opacity(0.88))
          .on_click((_e, cx) => this.saveBot(cx)).child(this.creating ? "잠시만요…" : b ? "저장" : "만들고 켜기")));
  }

  orderedBots() {
    return orderedBots(this.bots, shared(BOT_ORDER));
  }

  dropBot(cx) {
    const d = this.drag;
    this.drag = null;
    if (d?.moved && d.to != null && d.to !== d.from && d.to !== d.from + 1) {
      const names = this.orderedBots().map((b) => b.name).filter((n) => n !== d.name);
      names.splice(d.to > d.from ? d.to - 1 : d.to, 0, d.name);
      setShared(BOT_ORDER, names);
    }
    cx.notify();
  }

  // Only change hb's own default titles. Leave custom titles and unrelated tabs alone.
  syncBotTabs(bots) {
    if (this.cfg.machine) return; // the host names its tabs
    const tabs = new Map(spaces().flatMap(s => s.tabs.map(t => [t.id, t.name])));
    for (const b of bots) {
      const previous = this.bots.find(old => old.name === b.name);
      for (const [chat, c] of Object.entries(b.chats || {})) {
        if (!c.tab || !c.terminal || !tabs.has(c.tab)) continue;
        const suffix = chat === "home" ? "" : "/" + chat;
        const title = tabs.get(c.tab), name = botLabel(b) + suffix;
        if (title !== name && (title === b.name + suffix || (previous && title === botLabel(previous) + suffix))) {
          run("tab.rename", { id: c.tab, name });
        }
      }
    }
  }

  // Bot terminals and tabs, from hb's own records.
  // config.self is the name the bots' Mac uses for this one.
  term(id) {
    const machine = this.cfg.machine;
    if (!id || !machine) return id;
    if (this.cfg.self && id.startsWith(this.cfg.self + "/")) return id.slice(this.cfg.self.length + 1);
    return id.includes("/") ? id : `${machine}/${id}`;
  }

  // The reverse of term(): the id as the bots' Mac knows it.
  hostId(id) {
    const machine = this.cfg.machine;
    if (!id || !machine) return id;
    if (id.startsWith(machine + "/")) return id.slice(machine.length + 1);
    return id.includes("/") || !this.cfg.self ? id : this.cfg.self + "/" + id;
  }

  // A handover row with its ids as this window knows them.
  localRow(row) {
    if (!this.cfg.machine) return row;
    const out = { ...row };
    if (row.source) out.source = { ...row.source, terminal: this.term(row.source.terminal) };
    if (row.targets) out.targets = row.targets.map(x => ({ ...x, terminal: this.term(x.terminal), space: this.term(x.space), tab: this.term(x.tab) }));
    if (row.options) out.options = row.options.map(id => this.term(id));
    return out;
  }

  section(t, title, count, extra) {
    return h_flex().h(31).pl(16).pr(10).items_center().gap(5)
      .child(div().text_size(SIZE.head).font_medium().text_color(t.muted).child(title))
      .when(count !== null, el => el.child(div().text_size(11).text_color(t.muted).child(String(count))))
      .child(div().flex_1())
      .when(Boolean(extra), (el) => el.child(extra));
  }

  stateTag(t, st, size = SIZE.sub) {
    const [g, word, c] = STATE[st];
    return h_flex().flex_none().gap(4).items_center().h(18).text_size(size).text_color(t.muted)
      .child(div().font_bold().text_color(c === "dim" ? t.muted : t[c]).child(g)).child(div().child(word));
  }

  needCard(t, n) {
    const sending = this.busy[n.id];
    const ticket = n.task ? this.tasks.find((k) => k.id === n.task) : null;
    const lit = shared("xforce.focusNeed")?.id === n.id;
    return v_flex().id(`need-card-${n.id}`).mx(8).p(10).gap(6).rounded(8).bg(lit ? t.selected : t.surface).border(lit ? 2 : 1).border_color(t.blocked)
      .child(h_flex().gap(6).items_start()
        .child(div().text_size(SIZE.name).font_bold().text_color(t.blocked).child("⚑"))
        .child(div().flex_1().min_w(0).text_size(SIZE.name).text_color(t.foreground).child(n.title || "(제목 없음)"))
        .child(div().id(`need-more-${n.id}`).flex_none().px(6).rounded(4).text_size(SIZE.sub).text_color(t.muted).cursor_pointer()
          .hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip("크게 보기")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.openDetail(cx, { kind: "need", id: n.id, bot: n.from }); }).child("상세 ↗")))
      .child(div().text_size(SIZE.sub).text_color(t.muted).child(`${botRef(this.bots, n.from)} · ${n.age ?? ""}`))
      .when(Boolean(n.task), (el) => el.child(div().id(`need-task-${n.id}`).truncate().text_size(SIZE.sub).text_color(t.muted)
        .tooltip(`티켓 ${n.task}`).child(`▸ ${ticket?.title || `티켓 ${n.task}`}`)))
      .child(n.options?.length
        ? h_flex().flex_wrap().gap(6).children(n.options.map((o, k) =>
          div().id(`need-${n.id}-${k}`).px(10).py(4).rounded(6).border(1).border_color(t.input)
            .bg(sending === o ? t.selected : t.raised).text_size(SIZE.sub + 0.5).font_medium().text_color(t.foreground)
            .cursor_pointer().hover((s) => s.bg(t.hover))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); this.openDetail(cx, { kind: "need", id: n.id, bot: n.from }, o); })
            .child(sending === o ? `… ${o}` : this.pick[n.id] === o ? `◉ ${o}` : o)))
        : div().text_size(SIZE.sub).text_color(t.muted).child("채팅에서 답하세요 (deep answer)"))
      .child(div().text_size(SIZE.sub - 1).text_color(t.dim).child("선택지를 누르면 크게 열려요 · 보내기는 따로"));
  }

  botRow(t, b, row, i) {
    const label = botLabel(b);
    const { state: st, terminal, auto } = row;
    // config.colors: {name: [stripe, text]}. Identity stays stable as work changes state.
    const [stripe,ink] = botColors(this.cfg,b.name);
    const badge = ({working:"#6CE3D6",blocked:"#FFC67C",broken:"#FF8686",paused:"#FFC67C",done:"#9AC4FF"})[st] ?? t.muted;
    // config.botTabs: {name: tab title} for a bot that lives on another machine and is shown in a local tab.
    const tabName = this.cfg.botTabs?.[b.name];
    const awayTab = tabName && terminal?.includes("/") && terminal === b.chats?.home?.terminal
      ? spaces().find(s => !s.machine && s.name === "Bots")?.tabs.find(t => t.name === tabName)
      : null;
    const focused = row.focused || (awayTab && awayTab.id === spaces().find(s => s.active)?.tabs.find(t => t.active)?.id);
    const scheduled = auto && (auto.failed[0] ?? auto.busy[0] ?? auto.pending[0] ?? auto.next);
    const automationText = auto?.down ? "자동화 서비스 연결 확인 필요"
      : scheduled ? (auto.failed.length ? "실패 · " : auto.busy.length ? "실행 중 · " : auto.pending.length ? automationResult(scheduled.last)[1] + " · " : "다음 " + hhmm(scheduled.next) + " · ") + this.autoLabel(scheduled)
      : auto ? (auto.enabled.length ? "이벤트 대기 중" : "켜진 자동화 없음") : null;
    const detail = t.muted;
    const ticket = linkedTicket(this.tasks, row.active, id => this.term(id), b.name);
    const subtitle = ticket?.title ?? row.workerTarget ?? (roleOf(this.cfg,b) || engineName(b.agent ?? "claude"));
    const workers = row.jobs.length, sessions = row.chatIds.length + (b.conversations ?? []).filter(s => !row.chatIds.includes(this.term(s.terminal))).length;
    const asks = this.needs.filter((n) => n.from === b.name);
    const mail = b.conversations?.reduce((n,s) => n + s.unread,0);
    const counts = [mail && `✉ ${mail}`, asks.length && `⚑ ${asks.length}`, workers && `워커 ${workers}`, sessions && `세션 ${sessions}`].filter(Boolean).join(" · ");
    const prefix = counts ? counts + " · " : "";
    const av = Avatar.new().size(24).flex_none().rounded_full().overflow_hidden().bg(t.raised)
      .fallback(AvatarFallback.new().size_full().flex().items_center().justify_center().text_size(10.5).font_bold()
        .text_color(t.foreground).child(letter(label)));
    return h_flex().id(`bot-${b.name}`).mx(8).py(6).px(8).gap(9).items_center().rounded(7)
      .bg(focused ? t.selected : t.chrome)
      .border_l(3).border_color(stripe)
      .when(!!row.workerTarget, el => el.tooltip(terminal ? "대화 세션 열기" : asks.length ? "결정 대기 보기" : "열린 대화 세션 없음"))
      .when(terminal || asks.length, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => {
        if (this.dragMoved) return;
        if (!terminal && asks.length) return this.openDetail(cx, { kind: "need", id: asks[0].id, bot: b.name });
        if (awayTab) run("tab.select", { id: awayTab.id });
        else run(row.peek ? "terminal.peek" : "agent.focus", { terminal }); }))
      .on_hover((on, cx) => this.flyHover(b.name, "trigger", on, cx))
      .on_window_mouse_move((e, cx) => this.flyMove(b.name, "trigger", e, cx))
      .on_mouse_down("left", (e) => { this.drag = isAutomationBot(b) ? null : { name: b.name, from: i, y0: e.position.y, moved: false, to: null }; this.dragMoved = false; })
      .on_mouse_move((e, cx) => {
        const d = this.drag;
        if (!d?.moved) return;
        const to = dropPosition(this.bots, i + (e.local_position.y < e.bounds.height / 2 ? 0 : 1));
        if (to !== d.to) { d.to = to; cx.notify(); }
      })
      .when(this.drag?.moved && this.drag.name === b.name, (el) => el.opacity(0.45))
      .child(this.avatars.has(b.name) ? av.image(AvatarImage.new(`${MOD}/avatars/${b.name}.png`).size_full().rounded_full()) : av)
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(SIZE.name).font_semibold().text_color(ink).child(label))
          .child(div().flex_none().px(6).py(2).rounded(5).bg(t.surface).text_size(11).font_medium().text_color(badge)
            .child(row.label ?? (st === "working" ? "진행 중" : STATE[st][1]))))
        .child(div().min_w(0).truncate().text_size(SIZE.sub).text_color(detail)
          .child(prefix + (b.error || asks[0]?.title || automationText || (awayTab && !ticket ? terminal.split("/")[0] + " · SSH" : subtitle)))));
  }

  transfer(cx, terminal, row, space) {
    if (this.splitting.has(terminal)) return;
    const found = terminals().find(t => t.address === terminal);
    const args = requestArgs(found && { ...found, address: this.hostId(found.address) },
      row && { ...row, source: { ...row.source, terminal: this.hostId(row.source.terminal) } }, this.hostId(space));
    if (!args) { this.error = "원본 대화와 입력 상태를 확인하세요"; return cx.notify(); }
    this.splitting.add(terminal);
    cx.notify();
    cx.spawn(async cx => {
      try {
        const result = this.localRow(await this.hb(args));
        const old = this.transfers.find(r => r.id === result.id);
        this.transfers = [{...old,...result,reason:result.reason},...this.transfers.filter(r => r.id !== result.id)];
      } catch { this.error = "분리 결과 확인 필요 · 원본 유지"; }
      finally { this.splitting.delete(terminal); cx.notify(); }
    });
  }

  transferRows(t, b) {
    const terms = terminals(), ss = spaces();
    const action = (id, label, fn) => div().id(id).px(4).py(2).rounded(4).cursor_pointer()
      .text_color(t.accent).hover(s => s.bg(t.hover)).on_click((_e,cx) => { cx.stop_propagation(); fn(cx); }).child(label);
    const jump = id => {
      const pane = agents().some(a => a.address === id);
      run(pane ? "agent.focus" : "terminal.peek", {terminal:id});
    };
    // A record whose bot is gone still needs a place to be seen.
    const known = row => this.bots.some(x => x.name === row.source.bot);
    return this.transfers.filter(row => known(row) ? row.source.bot === b.name : b === this.bots[0]).map(row => {
      const id = row.id, src = row.source, original = terms.find(x => sameSource(x,src));
      const panel = v_flex().id("transfer-" + id).ml(20).mr(6).px(6).py(4).gap(2).rounded(5).bg(t.surface)
        .text_size(SIZE.sub).text_color(t.foreground);
      const head = h_flex().items_center().gap(4).child(div().flex_1().min_w(0).truncate()
        .tooltip(src.thread || src.terminal + " · PID " + src.pid).child(botRef(this.bots, src.bot ?? "") + " " + src.terminal + " → " + (row.reason || (row.owner ? "배정됨" : row.phase === "linked" ? "기존 담당" : "분리 준비 중"))));
      if (original) head.child(action("origin-" + id,"원본",() => {
        if (terminals().some(x => sameSource(x,src))) jump(src.terminal);
      }));
      else head.child(div().text_color(t.muted).child("원본 확인 필요"));
      panel.child(head);
      for (const target of row.targets) {
        const view = targetView(row,target,terms,ss);
        const line = h_flex().gap(4).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(target.name).child(target.name))
          .child(div().child(view.label));
        if (view.open) line.child(action("open-" + id + target.name,"열기",() => {
          if (targetView(row,target,terminals(),spaces()).open === view.open) jump(view.open);
        }));
        panel.child(line);
        if (view.location) panel.child(div().truncate().tooltip(view.location).text_color(t.muted).child(view.location));
      }
      for (const ticket of row.tickets) {
        const names = row.targets.filter(w => w.tickets.includes(ticket)).map(w => w.name).join(", ");
        const ticketKey = id + ticket;
        panel.child(action("ticket-" + ticketKey, "티켓 " + ticket + (names && row.targets.length > 1 ? " · " + names : ""),cx => {
          if (hasNode(layout(),"tickets")) return openTicket(ticket);
          if (this.splitTicket?.key === ticketKey) { this.splitTicket = null; return cx.notify(); }
          this.splitTicket = {key:ticketKey,text:"불러오는 중"};
          cx.notify();
          cx.spawn(async cx => {
            let text;
            try {
              const task = await this.hb(["task","show",ticket]);
              text = task.title + " · " + task.status + " · " + (task.owner || "미배정");
            } catch { text = "티켓 조회 실패"; }
            if (this.splitTicket?.key === ticketKey) this.splitTicket.text = text;
            cx.notify();
          });
        }));
        if (this.splitTicket?.key === ticketKey) panel.child(div().child(this.splitTicket.text));
      }
      if (row.phase === "choose" && original) for (const space of row.options) {
        const dest = ss.find(s => s.id === space);
        if (dest) panel.child(action(id + space, dest.name + " · " + space, cx => this.transfer(cx,src.terminal,row,space)));
      }
      return panel;
    });
  }

  subRow(t, b, s) {
    const [g, word, c] = s.resume ? ["◷", s.resume, "muted"] : STATE[s.state] ?? STATE.idle;
    const where = s.repo ? serviceName(s.repo) : null;
    return v_flex().id(`sub-${b.name}-${s.id}`).px(6).py(3).gap(1).rounded(5).cursor_pointer()
      .text_size(SIZE.sub).text_color(t.foreground).when(s.focused, (el) => el.bg(t.selected)).hover((x) => x.bg(t.hover))
      .tooltip([`${s.worker ? "워커" : "대화 세션"} · ${s.name} · ${word} · ${s.id}`, s.path].filter(Boolean).join("\n"))
      .on_click(() => { if (!this.dragMoved) run(s.pane ? "agent.focus" : "terminal.peek", { terminal: s.id }); })
      .child(h_flex().h(20).gap(6).items_center()
      .child(div().w(12).flex_none().font_bold().text_color(c === "dim" ? t.muted : t[c]).child(g))
      .child(div().flex_none().text_color(t.muted).child(s.worker ? "워커" : "세션"))
      .child(div().flex_1().min_w(0).truncate().child(shared("xforce.displayNames")?.[s.id] || s.name))
      .child(div().flex_none().text_color(t.muted).child(word))
      .when(b.agent === "codex" && !s.worker && this.cfg.hb_bin && s.id !== this.term(b.splitHome || b.chats?.home?.terminal) && (!b.sessionOnly || !!b.splitHome),
        el => el.child(div().id("split-" + s.id).px(4).rounded(4).text_color(t.accent).hover(x => x.bg(t.selected))
          .tooltip("기존 담당을 찾거나 독립 작업자에게 넘기기")
          .on_mouse_down("left",(_e,cx) => cx.stop_propagation())
          .on_click((_e,cx) => { cx.stop_propagation(); this.transfer(cx,s.id); })
          .child(this.splitting.has(s.id) ? "분리 준비 중" : "분리")))
      .when(s.worker && !s.id.startsWith("local:"), el => el.children((s.pane ?
        [["여기","terminal.show",null]] : [["탭","terminal.keep","tab"],["오른쪽","terminal.keep","right"],["아래","terminal.keep","down"]])
        .map(([label,action,place]) => div().id("place-"+s.id+"-"+label).px(3).rounded(4)
          .tooltip(place ? "현재 공간에 작업자 배치" : "현재 창에서 작업자를 임시로 보기")
          .hover(x => x.bg(t.selected)).on_mouse_down("left",(_e,cx) => cx.stop_propagation())
          .on_click((_e,cx) => { cx.stop_propagation(); run(action,place ? {terminal:s.id,place} : {terminal:s.id}); }).child(label))))
      .child(div().id(`sub-more-${s.id}`).flex_none().px(4).rounded(4).text_color(t.muted).hover((x) => x.bg(t.selected).text_color(t.foreground))
        .tooltip("자세히").on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.openDetail(cx, { kind: "session", id: s.id, bot: b.name }); }).child("ⓘ")))
      .when(Boolean(where), (el) => el.child(div().pl(18).truncate().text_size(SIZE.sub - 0.5).text_color(t.muted).child(where)));
  }

  // Hover flyout, as t3-spaces' Spaces flyout: opens at once, closes 240 ms after the pointer leaves both row and body.
  flyMove(name, part, { local_position: p, bounds }, cx) {
    // GPUI can skip hover-out when the pointer crosses a popup boundary.
    if (this.fly?.name !== name) return;
    const inside = p.x >= 0 && p.y >= 0 && p.x < bounds.width && p.y < bounds.height;
    this.flyHover(name, part, inside, cx);
  }

  flyHover(name, part, on, cx) {
    if (this.detail || (on && this.drag?.moved)) return;
    const f = this.fly?.name === name ? this.fly : (on && part === "trigger" ? { name } : null);
    if (!f || !!f[part] === on) return;
    this.fly?.timer?.cancel();
    if (this.fly && this.fly !== f) { this.fly = null; }
    f.timer = null;
    f[part] = on;
    if (on) f.locked = false; // opened from the top strip: normal hover rules from the first touch
    if (f.trigger || f.body || f.locked) { if (this.fly !== f) { this.fly = f; cx.notify(); } return; }
    f.timer = cx.timer.after(240, (cx) => {
      if (this.fly !== f || f.trigger || f.body || f.locked) return;
      this.fly = null;
      cx.notify();
    });
  }

  async talk(cx, bot, id) {
    if (this.openingTalk) return;
    this.openingTalk = true;
    try {
      await openConversation(this, bot, id, {hc,run,agents});
      await this.load(cx);
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.openingTalk = false;
      cx.notify();
    }
  }

  flyBody(t, b, row, asks) {
    const chats = this.cfg.hb_bin ? [...(b.conversations ?? [])].sort((a,b) =>
      b.unread - a.unread || b.updated.localeCompare(a.updated)) : [];
    const create = this.cfg.hb_bin && b.canTalk;
    const talkButton = (id,label,tip) => div().id("talk-"+b.name+"-"+(id || "new"))
      .px(6).py(5).rounded(5).cursor_pointer().text_size(SIZE.sub).text_color(t.foreground)
      .hover(x => x.bg(t.hover)).tooltip(tip).on_click((_e,cx) => this.talk(cx,b.name,id)).child(label);
    const zoom = Number(settings()?.zoom) || 1;
    const vh = (globalThis.window?.viewport_size?.()?.height ?? 800) / zoom;
    const head = (text) => div().px(6).pt(4).text_size(SIZE.sub).font_medium().text_color(t.muted).child(text);
    const workers = row.subs.filter((x) => x.worker), helpers = row.subs.filter(x => !x.worker && !chats.some(s => this.term(s.terminal) === x.id));
    if (row.homeSession) helpers.unshift(row.homeSession);
    const est = 44 + 34 * (1 + chats.length + (create ? 1 : 0)) + asks.length * 150 + (workers.length ? 26 + workers.length * 46 : 0) + (helpers.length ? 26 + helpers.length * 46 : 0)
      + (!asks.length && !workers.length && !helpers.length ? 30 : 0);
    return v_flex().id(`fly-${b.name}`).w(360).h(Math.min(est, Math.max(120, vh - 20))).overflow_y_scrollbar().p(8).gap(4)
      .rounded(10).border(1).border_color(t.border).bg(t.chrome).shadow_lg()
      .on_hover((on, cx) => this.flyHover(b.name, "body", on, cx))
      .on_window_mouse_move((e, cx) => this.flyMove(b.name, "body", e, cx))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(div().px(6).text_size(SIZE.name).font_semibold().text_color(t.foreground).child(botLabel(b)))
      .child(div().id("purpose-"+b.name).px(6).py(5).rounded(5).cursor_pointer()
        .text_size(SIZE.sub).text_color(t.muted).hover(s=>s.bg(t.hover))
        .tooltip(roleOf(this.cfg,b) || "이름, 할 일, 엔진, 사진을 고치거나 봇을 지워요")
        .on_click((_e,cx)=>this.openEdit(b,cx))
        .child(div().truncate().child(roleOf(this.cfg,b) ? roleOf(this.cfg,b)+"  ✎" : "✎ 할 일 적기 · 봇 고치기")))
      .when(!!create, el => el.child(talkButton(null,"＋ 독립 대화","새 대화를 별도 탭에서 시작")))
      .children(chats.map(s => talkButton(s.id,conversationLabel(s),s.model+" · "+s.id+" · /inbox")))
      .when(asks.length > 0, (el) => el.child(head(`⚑ 확인 필요 ${asks.length}`))
        .children(asks.map((n) => this.needCard(t, n).mx(0))))
      .when(workers.length > 0, (el) => el.child(head(`워커 ${workers.length}`)).children(workers.map((x) => this.subRow(t, b, x))))
      .when(helpers.length > 0, (el) => el.child(head(`세션 ${helpers.length}`)).children(helpers.map((x) => this.subRow(t, b, x))))
      .when(!chats.length && !asks.length && !workers.length && !helpers.length, (el) => el.child(div().px(6).py(4).text_size(SIZE.sub).text_color(t.muted)
        .child("열린 세션 없음")));
  }

  /** Big fixed panel: never sends by itself. */
  openDetail(cx, d, pick) {
    this.fly?.timer?.cancel();
    this.detail = d;
    this.fly = d.bot ? { name: d.bot, locked: true } : null;
    if (pick) this.pick[d.id] = pick;
    if (d.kind === "need" && !this.gateBody.has(d.id)) {
      cx.spawn(async (cx) => {
        await loadNeedBody(this.gateBody,this.needs.find(n => n.id === d.id),args => this.hb(args));
        cx.notify();
      });
    }
    cx.notify();
  }

  closeDetail(cx) { this.detail = null; this.fly = null; cx.notify(); }

  detailPanel(t, rows) {
    const d = this.detail;
    const zoom = Number(settings()?.zoom) || 1;
    const vp = globalThis.window?.viewport_size?.();
    const w = Math.min(600, (vp?.width ?? 1200) / zoom - 40), h = Math.min(760, (vp?.height ?? 800) / zoom - 40);
    const big = 15, label = (x) => div().text_size(SIZE.sub).font_medium().text_color(t.muted).child(x);
    const para = (text) => v_flex().gap(4).children(String(text).split("\n").map((l) => div().text_size(big - 1).text_color(t.foreground).child(l || " ")));
    const ticketBox = (k, extra) => v_flex().id(`detail-ticket-${k.id}`).p(10).gap(4).rounded(8).bg(t.surface).border(1).border_color(t.border).tooltip(`티켓 ${k.id}`)
      .child(div().text_size(big).font_semibold().text_color(t.foreground).child(k.title || `티켓 ${k.id}`))
      .child(div().text_size(SIZE.sub).text_color(t.muted).child([`상태 ${k.status}`, k.waiting_on && `기다림: ${k.waiting_on}`,
        k.blocked_by?.length && `막힘: ${k.blocked_by.join(", ")}`, ...(extra ?? [])].filter(Boolean).join(" · ")))
      .when(Boolean(k.note), (el) => el.child(div().text_size(SIZE.sub).text_color(t.muted).child(String(k.note))));
    let title, body;
    if (d.kind === "need") {
      const n = this.needs.find((x) => x.id === d.id);
      title = `⚑ 결정 · ${botRef(this.bots, d.bot)}${n?.age ? ` · ${n.age}` : ""}`;
      if (!n) body = [div().text_size(big).text_color(t.muted).child("이미 처리됐거나 사라진 질문이에요.")];
      else {
        const k = n.task && this.tasks.find((x) => x.id === n.task);
        const gate = this.gateBody.get(n.id), pick = this.pick[n.id], sending = this.busy[n.id];
        body = [
          div().text_size(19).font_semibold().text_color(t.foreground).child(n.title || "(제목 없음)"),
          ...(n.task ? [label("관련 티켓"), k ? ticketBox(k) : div().text_size(big - 1).text_color(t.muted).child(`티켓 ${n.task}`)] : []),
          label("본문"),
          gate === undefined ? para("본문을 불러오지 못했어요. 다음 갱신 때 다시 시도합니다.") : gate === null ? div().text_size(big - 1).text_color(t.muted).child("… 불러오는 중") : gate ? para(gate) : div().text_size(big - 1).text_color(t.muted).child("본문 없음"),
          label(n.options?.length ? "선택지 (고른 뒤 아래 ‘답변 보내기’)" : "선택지 없음 · 채팅에서 답하세요"),
          ...(n.options ?? []).map((o, i) => {
            const on = pick === o, rec = n.recommended === i + 1;
            return h_flex().id(`detail-opt-${i}`).p(10).gap(10).items_center().rounded(8).border(on ? 2 : 1)
              .border_color(on ? t.accent : t.input).bg(on ? t.selected : t.raised).cursor_pointer().hover((x) => x.bg(t.hover))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { if (!sending) { this.pick[n.id] = o; cx.notify(); } })
              .child(div().flex_none().text_size(big).font_bold().text_color(on ? t.accent : t.dim).child(on ? "◉" : "○"))
              .child(div().flex_1().min_w(0).text_size(big).text_color(t.foreground).child(o))
              .when(rec, (el) => el.child(div().flex_none().px(6).rounded(4).bg(t.accent).text_size(SIZE.sub).text_color(t.accent_foreground).child("추천")));
          }),
          ...(d.error ? [div().text_size(big - 1).text_color(t.blocked).child(`✕ ${d.error}`)] : []),
          ...(n.options?.length ? [h_flex().gap(8).justify_end().pt(4)
            .child(div().id("detail-send").h(34).px(16).flex().items_center().rounded(7)
              .bg(pick && !sending ? t.solid : t.raised).text_size(big - 1).font_semibold()
              .text_color(pick && !sending ? t.solid_foreground : t.dim)
              .when(Boolean(pick) && !sending, (el) => el.cursor_pointer().hover((x) => x.opacity(0.88)))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { if (this.detail === d && pick && !sending) this.answer(cx, n, pick); })
              .child(sending ? `… 보내는 중: ${sending}` : pick ? `답변 보내기: ${pick}` : "선택지를 먼저 고르세요"))] : []),
        ];
      }
    } else {
      const row = rows.get(d.bot);
      const s = row?.homeSession?.id === d.id ? row.homeSession : row?.subs.find((x) => x.id === d.id);
      const job = (this.jobsCache ?? []).find((j) => j.id === d.id);
      const k = s && linkedTicket(this.tasks, [{ id: s.id, worker: s.worker ? { name: s.name } : undefined }], (l) => this.term(l), s.worker ? d.bot : undefined);
      title = `${s?.worker ? "워커" : "보조 세션"} · ${botRef(this.bots, d.bot)}`;
      body = !s ? [div().text_size(big).text_color(t.muted).child("이제 살아 있지 않은 세션이에요.")] : [
        div().text_size(19).font_semibold().text_color(t.foreground).child(shared("xforce.displayNames")?.[s.id] || s.name),
        div().text_size(big - 1).text_color(t.muted).child(`${STATE[s.state]?.[0] ?? ""} ${STATE[s.state]?.[1] ?? s.state} · 터미널 ${s.id}`),
        label("레포"),
        div().text_size(big).text_color(t.foreground).child(s.repo ? serviceName(s.repo) : "모름"),
        ...(s.path ? [label("작업 경로"), div().text_size(big - 2).text_color(t.foreground).child(s.path)] : []),
        label("연결 티켓"),
        k ? ticketBox(k, [job?.phase && `단계 ${job.phase}`, job?.progress && `진척 ${job.progress}`, job?.updatedAt && `보고 ${ago(Date.now() - job.updatedAt)} 전`])
          : div().text_size(big - 1).text_color(t.muted).child("연결된 진행 중 티켓 없음"),
        h_flex().justify_end().pt(4).child(div().id("detail-go").h(32).px(14).flex().items_center().rounded(7).bg(t.raised)
          .border(1).border_color(t.input).text_size(big - 1).text_color(t.foreground).cursor_pointer().hover((x) => x.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => run(s.pane ? "agent.focus" : "terminal.peek", { terminal: s.id })).child("터미널로 이동")),
      ];
    }
    return v_flex().id("detail-panel").w(Math.max(300, w)).h(Math.max(200, h)).rounded(12).border(1).border_color(t.input).bg(t.chrome).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().flex_none().h(44).px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(big).font_semibold().text_color(t.foreground).child(title))
        .child(div().id("detail-close").size(28).flex().items_center().justify_center().rounded(6).text_size(16).text_color(t.muted)
          .cursor_pointer().hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip("닫기 (보내지 않음)")
          .on_click((_e, cx) => this.closeDetail(cx)).child("✕")))
      .child(v_flex().id("detail-scroll").flex_1().min_h(0).overflow_y_scrollbar().p(14).gap(10).children(body));
  }

  agentRow(t, a, now) {
    const name = a.pane_name || `${engineName(a.program?.name ?? a.app ?? "agent")} · ${a.space_name}`;
    return h_flex().id(`agent-${a.address}`).min_h(30).py(4).mx(8).px(8).gap(9).items_center().rounded(8)
      .when(a.focused, (el) => el.bg(t.selected))
      .hover((x) => x.bg(a.focused ? t.selected : t.hover)).cursor_pointer()
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .child(this.stateTag(t, STATE[a.status] ? a.status : "idle"))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().id(`agent-name-${a.address}`).truncate().tooltip(name).text_size(SIZE.name).font_medium().text_color(t.foreground).child(name))
        .child(div().text_size(SIZE.sub).text_color(t.muted).child(a.title || a.tab_name)))
      .when(a.since != null, (el) => el.child(div().flex_none().text_size(SIZE.sub).text_color(t.muted).child(ago(now - a.since))));
  }

  /** One 최근 활동 row: kind · who · how long ago, one line of what, the ticket. A click opens it in the right panel. */
  activityRow(t, e, i, now) {
    const [g, word] = KIND[e.kind] ?? ["•", e.kind ?? "활동"];
    const at = Date.parse(e.ts ?? "");
    const what = String(e.text ?? "").split("\n")[0].trim();
    return v_flex().id(`act-${i}`).mx(6).px(10).py(5).gap(1).rounded(8)
      .when(Boolean(e.task), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => openTicket(e.task)))
      .child(h_flex().gap(6).items_center().text_size(SIZE.sub)
        .child(div().flex_none().font_bold().text_color(t.foreground).child(g))
        .child(div().flex_none().font_semibold().text_color(t.foreground).child(word))
        .child(div().flex_1().min_w(0).text_color(t.muted).child(e.who ? `· ${botRef(this.bots, e.who)}` : ""))
        .when(!Number.isNaN(at), (el) => el.child(div().flex_none().text_color(t.muted).child(ago(now - at) === "방금" ? "방금" : `${ago(now - at)} 전`))))
      .when(Boolean(what), (el) => el.child(div().id(`act-what-${i}`).truncate().tooltip(String(e.text).trim()).text_size(SIZE.sub).text_color(t.foreground).child(what)))
      .when(Boolean(e.title), (el) => el.child(div().text_size(SIZE.sub).text_color(t.muted).child(`▸ ${e.title}`)));
  }

  render() {
    { const st = findNode(layout(), "tools"); const on = !st || st.active === "bots"; if (on && (!this.shownBefore || !!st !== this.hadStack)) { this.hadStack = !!st; this.fitted = null; this.shownBefore = true; this.fit?.(); } else if (!on) this.shownBefore = false; }
    const t = theme();
    const now = Date.now();
    const live = agents();
    const rows = botRows(this.bots, live, terminals(), this.workerRegistry, id => this.term(id), this.needs, this.autos, this.cfg.home, this.tasks, this.jobUpdates);
    this.rowsCache = rows;
    if (this.bots.length && shared("xforce.machine") !== (this.cfg.machine ?? "")) setShared("xforce.machine", this.cfg.machine ?? "");
    for (const b of this.bots) {
      const homeTerminal = b.splitHome || b.chats?.home?.terminal || "";
      if (shared(`hb.${b.name}.home`) !== homeTerminal) setShared(`hb.${b.name}.home`,homeTerminal);
    }
    // Agents shows a bot under its name or its label.
    const colors = Object.fromEntries(this.bots.flatMap(b => [b.name, botLabel(b)].map(name => [name, botColors(this.cfg,b.name)])));
    if (JSON.stringify(shared("xforce.botColors") ?? {}) !== JSON.stringify(colors)) setShared("xforce.botColors", colors);
    const bots = { blocked: 0, startup: 0, working: 0, done: 0, idle: 0, down: 0, broken: 0, paused: 0 };
    for (const row of rows.values()) bots[row.state]++;
    const gates = this.needs.length;
    const badge = gates ? "⚑" + gates : "";
    if (badge !== this.badge) {
      this.badge = badge;
      setShared("xforce.badge.bots", badge);
    }
    const summary = { needs: this.needs.map(({ id, title, task }) => ({ id, title, task })), bots };
    const key = JSON.stringify(summary);
    if (key !== this.summaryKey) { this.summaryKey = key; setShared("xforce.summary", summary); }
    // Share only display metadata. Never expose prompts, folders or engine IDs.
    const sessions = this.orderedBots().map(b => ({
      key:b.name, bot:botLabel(b), ids:rows.get(b.name)?.chatIds ?? [],
      chats:(b.conversations ?? []).map(c => ({id:c.id,terminal:this.term(c.terminal),
        title:c.title,model:c.model,turns:c.turns,unread:c.unread,state:c.state}))
    }));
    const sessionKey = JSON.stringify(sessions);
    if (this.sessionKey !== sessionKey) {
      this.sessionKey = sessionKey;
      setShared("xforce.sessionIndex",sessions);
    }
    const botTerms = new Set([...rows.values()].flatMap(row => row.chatIds));
    const botSpaces = [...new Set(live.filter((a) => botTerms.has(a.address)).map((a) => a.space))].sort();
    const ids = [...botTerms].sort();
    if (ids.join() !== this.botTermKey) { this.botTermKey = ids.join(); setShared("xforce.botTerms", ids); }
    if (botSpaces.join() !== this.botSpaces) { this.botSpaces = botSpaces.join(); setShared("xforce.botSpaces", botSpaces); }

    const jobs = spaceJobs(rows, live, this.tasks, this.jobUpdates, id => this.term(id), botTerms, botSpaces);
    this.jobsCache = jobs;
    const jobKey = JSON.stringify(jobs);
    if (jobKey !== this.jobKey) {
      this.jobKey = jobKey;
      setShared("xforce.spaceJobs", jobs);
      setShared("xforce.workingJobs", jobs.filter(j => j.kind === "worker" && j.state === "working")
        .map(({id, name, bot, repo}) => ({id, name, bot, repo})));
    }

    const others = live.filter((a) => !botTerms.has(a.address));
    const byState = ORDER.map((st) => [st, others.filter((a) => a.status === st)]).filter(([, l]) => l.length);
    if (!this.only) setAgentOrder(byState.flatMap(([, l]) => l.map((a) => a.address)));

    const autosOn = this.autos.filter((a) => a.enabled !== false);
    const next = autosOn.map((a) => a.next).filter(Boolean).sort()[0];
    const down = this.autos.find((a) => a.daemon_down)?.daemon_down;

    // Each question once: under its bot (ticket shown on the card); questions from an unregistered asker stay on top.
    const { byBot, loose } = needsByBot(this.needs, this.bots);
    const ask = shared("xforce.focusNeed");
    if (ask?.n && ask.n !== this.askN) {
      this.askN = ask.n;
      const from = this.needs.find((n) => n.id === ask.id)?.from;
      if (from !== undefined) { this.fly?.timer?.cancel(); this.detail = { kind: "need", id: ask.id, bot: byBot.has(from) ? from : null };
        this.fly = byBot.has(from) ? { name: from, locked: true } : null; }
    }

    const d = this.drag;
    const dropLine = (k) => d?.moved && d.to === k && k !== d.from && k !== d.from + 1 ? div().mx(14).h(2).rounded(1).bg(t.accent) : null;
    const root = v_flex().id("orca-side").size_full().min_h(0).bg(t.chrome).overflow_y_scrollbar().pb(this.only ? 6 : 12)
      .on_window_mouse_move((e, cx) => {
        if (!this.drag) return;
        if (e.pressed_button !== "left") { this.drag = null; return cx.notify(); } // released outside the window
        if (!this.drag.moved && Math.abs(e.position.y - this.drag.y0) > 4) { this.drag.moved = this.dragMoved = true; cx.notify(); }
      })
      .on_window_mouse_up("left", (_e, cx) => { if (this.drag) this.dropBot(cx); })
      .when(this.only === "bots", (el) => el.border_b(1).border_color(t.border))
      .when(Boolean(this.error) && !(this.adding && this.error.startsWith("봇")), (el) => el.child(div().mx(12).mt(8).text_size(SIZE.sub).text_color(t.blocked).child(`✕ ${this.error}`)))
      .when(loose.length > 0, (el) => el
        .child(h_flex().id("loose-wrap").relative().w_full().child(div().flex_1().min_w(0).child(this.section(t, "⚑ 결정 대기", loose.length)))
          .child(Popup.new("loose-detail-pop", div()).anchor("top_left").absolute().top(0).right(0).size(1)
            .when(Boolean(this.detail) && this.detail.kind === "need" && !this.detail.bot, (p) => p.content(this.detailPanel(t, rows)))))
        .child(v_flex().gap(8).children(loose.map((n) => this.needCard(t, n)))))
      .child((findNode(layout(), "tools")
        // Same heading as t3-agents' "Agents" with projects (herdr-t3): 42 high, 18 in, 14 medium.
        ? (title, _c, extra) => h_flex().id("bots-heading").pl(18).pr(8).h(42).flex_none().items_center().justify_between()
          .child(div().text_size(14).font_medium().text_color(t.foreground).child(title)).child(extra)
        : (title, c, extra) => this.section(t, title, c, extra))("D.E.E.P.", this.bots.length, div().id("bot-new").size(26).rounded(6).flex().items_center().justify_center()
        .text_size(14).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("새 봇 만들기").on_click((_e, cx) => this.toggleAdd(cx)).child(this.adding ? "−" : "+")))
      .when(Boolean(this.adding), (el) => el.child(this.addBotForm(t)))
      .when(!this.bots.length && !this.adding, (el) => el.child(div().mx(16).py(8).text_size(SIZE.sub).text_color(t.muted).child("○ 등록된 봇 없음")
        .child(div().id("bot-defaults").mt(6).text_color(t.accent).cursor_pointer().tooltip("대화용 도우미와 자동화용 예약 봇. 나중에 지울 수 있어요")
          .on_click((_e, cx) => this.starterBots(cx)).child(this.creating ? "만드는 중…" : "＋ 기본 봇 둘 만들기"))))
      .when(Boolean(this.note), (el) => el.child(div().mx(16).py(4).text_size(SIZE.sub).text_color(t.muted).child(`↻ ${this.note}`)))
      .child(v_flex().gap(2).flex_none()
        .children(this.orderedBots().flatMap((b, i, all) => [dropLine(i),
          h_flex().id(`bot-wrap-${b.name}`).relative().w_full().child(div().flex_1().min_w(0).child(this.botRow(t, b, rows.get(b.name), i)))
            .child(Popup.new(`bot-fly-pop-${b.name}`, div()).anchor("top_left").absolute().top(0).right(0).size(1)
              .when(this.detail?.bot === b.name, (p) => p.content(this.detailPanel(t, rows)))
              .when(!this.detail && this.fly?.name === b.name && !this.drag?.moved, (p) => p.content(this.flyBody(t, b, rows.get(b.name), byBot.get(b.name) ?? [])))),
          ...(this.cfg.hb_bin ? (b.conversations ?? []).filter(s => s.unread).map(s =>
            div().id("inbox-"+s.id).mx(12).px(8).py(4).rounded(5).cursor_pointer()
              .text_size(SIZE.sub).text_color(t.accent).hover(x => x.bg(t.hover))
              .tooltip("해당 대화 열기 · /inbox로 목록 확인")
              .on_click((_e,cx) => this.talk(cx,b.name,s.id))
              .child("✉ 수신함 "+s.unread+" · "+(s.title || s.id.slice(0,8)))) : []),
          ...this.transferRows(t, b),
          ...(this.only && i === all.length - 1 && isAutomationBot(b) && this.autos.length ? this.autoLines(t, rows.get(b.name).auto) : []), ...(i === all.length - 1 ? [dropLine(all.length)] : [])]).filter(Boolean))
        .when(this.only === "bots" && this.quick.length > 0, (el) => el.children(this.quickLines(t))))
      .when(Boolean(this.projects) && !this.only, (el) => el.child(this.projects.section(t)))
      .when(!this.only && (autosOn.length > 0 || Boolean(down)), (el) => el
        .child(this.section(t, "예약", null))
        .child(div().mx(14).text_size(SIZE.sub + 0.5).text_color(down ? t.blocked : t.muted)
          .child(`예약 ${autosOn.length}개${next ? ` · 다음 ${hhmm(next)}` : ""}${down ? ` · ✕ 데몬 꺼짐 (${down})` : ""}`)))
      .when(!this.only && this.recent.length > 0, (el) => el
        .child(this.section(t, "최근 활동", null))
        .child(v_flex().gap(2).children(this.recent.slice(0, RECENT).map((e, i) => this.activityRow(t, e, i, now)))));
    return this.only === "bots" && findNode(layout(), "tools")
      ? div().id("bots-tab").size_full().bg(t.chrome).overflow_y_scrollbar().child(root.h_auto().flex_none().on_size_change((size) => this.measured(size)))
      : root;
  }
}
