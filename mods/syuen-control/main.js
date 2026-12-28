import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, writeTextFile, checking, focused, home, layout, panes, props, readTextFile, run, shared, setShared, spaces, terminals, theme, watchFolder } from "herdr";
import { widthMemory } from "./width.js";
import { panelCache, selection } from "./control.js";
import { hostView } from "./host.js";
import { dock, dockId, find, matches, display } from "./dock.js";

const key = id => "hb.control." + id;

export default class Control extends View {
  init(_, cx) {
    if (checking() || !props()?.controller) return;
    this.getPanels = panelCache();
    this.width = widthMemory(shared, setShared, run);
    cx.spawn(async cx => {
      // xforce-side's config says where the bots live: this Mac, or another one ("machine").
      let cfg = {};
      try { cfg = JSON.parse((await readTextFile(appHome() + "/mods/xforce-side/config.json")) ?? "{}"); } catch {}
      this.machine = cfg.machine || null;
      this.root = cfg.home || home() + "/.agents/bots";
      this.host = hostView(this.machine);
      this.follow(cx);
      cx.notify();
    });
  }

  follow(cx) {
    const root = this.root;
    // Hidden sidebar copies only start when first shown. Cover that cold start.
    const tree = layout();
    if (find(tree, "tools")?.active === "bots" && !find(tree, "sidebar")?.hidden) return;
    this.standalone = true;
    cx.spawn(async cx => {
      while (this.standalone) {
        if (!this.machine) this.watch = watchFolder(root);
        try {
          const raw = await readTextFile(root + "/_workers.json", { on: this.machine });
          if (this.standalone) this.registry = JSON.parse(raw ?? "{}");
        } catch { /* Retain the last valid snapshot. */ }
        cx.notify();
        if (this.machine) { await cx.sleep(5000); continue; } // folders on another Mac can't be watched
        try {
          let paths = await this.watch;
          while (this.standalone && paths.length && !paths.some(p => p === root || p.endsWith("/_workers.json"))) {
            this.watch = watchFolder(root);
            paths = await this.watch;
          }
          if (!paths.length) return;
        } catch { return; }
      }
    });
  }

  sync(cx) {
    if (!this.host) return;
    const { root, host } = this;
    const tree = layout();
    if (this.standalone && find(tree, "tools")?.active === "bots" && !find(tree, "sidebar")?.hidden) {
      this.standalone = false;
      this.watch?.cancel();
    }
    if (!this.standalone) {
      const text = shared("hb.routes." + root);
      if (typeof text === "string" && text !== this.snapshot) {
        try { this.registry = JSON.parse(text); } catch { return; }
        this.snapshot = text;
      }
    }
    if (!this.registry) return;
    const ss = spaces(), pp = panes();
    const rows = host.rows(this.getPanels(host.spaces(ss), host.terminals(terminals()), this.registry, root, host.panes(pp),
      id => host.toHost(shared(key(host.toHere(id))))));
    const visible = selection(rows, ss, pp);
    const body = find(tree, "work-body");
    if (!body) return;
    const existing = body.children.find(c => c.id === dockId);
    if (!rows.length && !existing) { this.pending = null; return; }
    if (matches(existing, rows)) {
      this.pending = null;
      display(existing, rows, visible, run);
      this.width(visible.size ? ss.find(s => s.active) : null, body, existing, cx);
      return;
    }
    if (existing && !existing.hidden && !rows.some(w => w.terminal && w.terminal === focused()?.terminal))
      run("layout.hide", { id: dockId });
    // Herdr's command bridge rejects layout trees deeper than 16 levels.
    const path = appHome() + "/layouts/" + shared("layout") + ".json";
    const signature = JSON.stringify(rows);
    if (this.pending === signature) return;
    this.pending = signature;
    cx.spawn(async () => {
      try {
        const before = await readTextFile(path);
        const file = JSON.parse(before), target = find(file, "work-body");
        if (this.pending !== signature || !target || !find(file, "hb-control-sync")) return;
        const old = target.children.find(c => c.id === dockId);
        if (matches(old, rows)) return;
        target.children = target.children.filter(c => c !== old);
        if (rows.length) target.children.push(dock(rows, old?.size, visible));
        await writeTextFile(path, JSON.stringify(file, null, 2) + "\n", before);
      } catch (error) {
        this.pending = null;
        console.error("Control layout: " + String(error));
      }
    });
  }

  render(cx) {
    const w = props() ?? {};
    if (!w.jobs) {
      if (this.getPanels && !checking()) this.sync(cx);
      return div();
    }
    // A header copy is replaced whenever its props change.
    this.headerRows ??= [w];
    const jobs = selection(this.headerRows, spaces(), panes()).get(w.id) ?? [];
    const repo = jobs.map(j => j.name).join(" · ");
    const t = theme();
    const row = h_flex().size_full().px(9).gap(8).items_center().bg(t.raised).text_size(12)
      .child(div().font_semibold().text_color(t.accent).child(w.name + (w.terminal ? " 관제" : " 관제 선택")))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).tooltip(repo).child(repo));
    if (w.terminal && jobs.some(j => shared(key(j.id)) === w.terminal)) {
      row.child(div().id("reset").cursor_pointer().text_color(t.muted).child("다시 선택")
        .on_click(() => jobs.forEach(j => setShared(key(j.id), ""))));
    }
    if (w.terminal) return row.child(div().id("control").text_color(t.foreground).cursor_pointer()
      .on_click(() => run("pane.focus", { terminal:w.terminal })).child(w.terminal));
    for (const id of w.options) {
      const p = panes().find(p => p.terminal === id);
      row.child(div().id(id).text_color(t.accent).cursor_pointer().tooltip(p?.name || p?.title || id)
        .on_click(() => setShared(key(w.id), id)).child(id));
    }
    return row;
  }
}
