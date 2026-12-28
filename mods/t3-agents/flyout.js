// A Popup paints the existing list beyond the rail without opening a second mod or taking focus.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Popup } from "gpui-base";
import { settings } from "herdr";
import { stop, focusStop } from "./focus.js";
import { RANK, SECTION } from "./rows.js";
import { alpha } from "./color.js";

export class AgentFlyout {
  reset() {
    this.timer?.cancel();
    this.timer = null;
    this.trigger = this.body = this.open = this.locked = false;
  }

  hover(part, on, cx) {
    this[part] = on;
    this.timer?.cancel();
    this.timer = null;
    if (this.locked) return;
    if (this.trigger || this.body) {
      if (!this.open) { this.open = true; cx.notify(); }
      return;
    }
    if (!this.open) return;
    // Only dismissal waits, so the pointer can cross the gap to the list.
    this.timer = cx.timer.after(240, cx => {
      this.timer = null;
      if (this.locked || this.trigger || this.body) return;
      this.open = false;
      cx.notify();
    });
  }

  toggle(cx) {
    if (this.locked) this.reset();
    else {
      this.timer?.cancel();
      this.timer = null;
      this.open = this.locked = true;
    }
    cx.notify();
  }

  draw(view, t, data, renderPanel) {
    const counts = [0, 0, 0, 0, 0];
    for (const fact of data.facts.values()) counts[fact.rank || RANK.idle]++;
    const zoom = Number(settings()?.zoom) || 1;
    const viewport = globalThis.window?.viewport_size?.();
    const summary = [RANK.blocked, RANK.working, RANK.done, RANK.idle].filter(k => counts[k]);
    const labels = summary.map(k => SECTION[k] + " " + counts[k]);
    // Reserve the arrow and title. Never crop the number behind a translated label.
    let room = (this.width ?? data.parts.rail?.size?.px ?? 235) - 132;
    const short = room < 88 + (counts[RANK.working] >= 10 ? 8 : 0) + (counts[RANK.blocked] >= 10 ? 8 : 0);
    const badges = [];
    for (const k of summary) {
      const urgent = k === RANK.blocked || k === RANK.working;
      const label = k === RANK.blocked ? "응답" : k === RANK.working ? "진행" : SECTION[k];
      const number = String(counts[k]);
      const cost = 36 + 8 * number.length;
      if (room < cost && !urgent) continue;
      const compact = room < cost || (urgent && short);
      badges.push({ k, text: (compact ? "●" : label) + " " + number });
      room -= compact ? 21 + 8 * number.length : cost;
    }
    const key = "ag-flyout-toggle";
    // One full-size target, including the text, padding and direction indicator.
    const button = h_flex().id(key).role("button").size_full().items_center().pl(18).pr(13).gap(10)
      .bg(this.locked ? t.selected : alpha(t.foreground, "0b")).border_t(1).border_b(1).border_color(this.open ? t.accent : t.border)
      .hover(s => s.bg(this.locked ? t.selected : t.hover)).cursor_pointer()
      .accessibility_label(["Agents", this.locked ? "목록 고정 해제" : "목록 열고 고정", ...labels].join(", "))
      .on_hover((on, cx) => this.hover("trigger", on, cx))
      .on_click((_e, cx) => this.toggle(cx))
      .child(div().flex_none().text_size(14).font_semibold().text_color(t.foreground).child("Agents"))
      .child(h_flex().flex_1().min_w(0).overflow_hidden().items_center().gap(8)
        .when(!labels.length, el => el.child(div().text_size(12).text_color(t.muted).child("없음")))
        .children(badges.map(({k, text}) => div().flex_none().whitespace_nowrap().text_size(12).font_medium()
          .text_color(k === RANK.blocked ? t.blocked : k === RANK.working ? t.working : k === RANK.done ? t.done : t.muted)
          .child(text))))
      .child(svg("mods/t3-agents/icons/chevron-right.svg").size(20).flex_none()
        .text_color(this.open ? t.accent : t.foreground));
    return h_flex().id("agents-summary").relative().size_full()
      .on_size_change((size, cx) => {
        const width = Math.floor(size.width / zoom);
        if (this.width !== width) { this.width = width; cx.notify(); }
      })
      .on_key_down((e, cx) => {
        if (e.keystroke !== "escape" || !this.open) return;
        cx.stop_propagation();
        this.reset();
        focusStop(view, key);
        cx.notify();
      })
      .child(stop(view, t, key, button))
      // As on agent detail cards, the anchor's lower left is the panel's upper left.
      .child(Popup.new("ag-flyout", div()).absolute().top(-1).right(0).size(1)
        .when(this.open, popup => {
          const { panel, height } = renderPanel();
          const w = Math.min(380, (viewport?.width ?? 800) / zoom - 20);
          const h = Math.min(530, height, (viewport?.height ?? 800) / zoom - 20);
          return popup.content(v_flex().id("ag-flyout-body").w(Math.max(1,w)).h(Math.max(1,h))
            .rounded(10).border(1).border_color(t.border).bg(t.chrome).shadow_lg().overflow_hidden()
            .on_hover((on, cx) => this.hover("body", on, cx))
            .child(panel));
        }));
  }
}
