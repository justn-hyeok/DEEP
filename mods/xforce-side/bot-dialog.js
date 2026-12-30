// The dialog behind + and ✎: makes, changes or removes one bot.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { appHome, closeOverlay, exec, home, props } from "herdr";
import * as fs from "fs/promises";
import { BotForm } from "./bot-form.js";
import { purpose, savePurpose } from "./purpose.js";
import { botLabel } from "./projects.js";

const ENGINE = { claude: "Claude Code", codex: "Codex", agy: "Antigravity" };
const SIZE = { title: 16, text: 13.5, small: 12.5 };

// shortcut: Herdr keeps a drawn picture by path, so a replaced one shows after the app restarts.
async function copyPhoto(name, photo) {
  const dir = `${appHome()}/mods/xforce-side/avatars`;
  await fs.mkdir(dir, { recursive: true });
  const r = await exec("/bin/cp", [photo, `${dir}/${name}.png`]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || photo);
}

export class BotDialog {
  constructor({ cfg, bot, role, bots }, hb) {
    this.agent = bot?.agent ?? "claude";
    this.model = bot?.model ?? "";
    this.more = false;
    this.cx = null;
    this.form = new BotForm({ bot, bots }, { hb, copyPhoto, home: home(), changed: () => this.cx?.notify(),
      dropNote: (name) => { if (purpose(cfg, name)) savePurpose(cfg, name, ""); } });
    const field = (placeholder, value) => {
      const input = InputState.new({ placeholder, value: value ?? "" });
      input.on("submit", (_e, cx) => this.run(cx, "save"));
      return input;
    };
    this.inputs = {
      label: field("예: 비서", bot && botLabel(bot)),
      role: field("예: 아침마다 일정을 정리해 알려 주기", role),
      model: field("비우면 기본 모델", this.model),
      workdir: field("예: ~/Dev/my-app", bot?.workdir),
      photo: field("예: ~/Pictures/bot.png"),
    };
    this.inputs[bot ? "role" : "label"].focus();
  }

  run(cx, action) {
    const id = props().overlay;
    const values = Object.fromEntries(Object.entries(this.inputs).map(([k, input]) => [k, input.value()]));
    cx.spawn(async (cx) => {
      this.cx = cx;
      if (await this.form[action]({ ...values, agent: this.agent })) closeOverlay(id);
    });
  }

  render(t) {
    const { bot, busy, error, saved, removing } = this.form;
    const field = (label, key) => v_flex().gap(6)
      .child(div().text_size(SIZE.small).font_medium().text_color(t.foreground).child(label))
      .child(Input.new(this.inputs[key]).h(38).px(12).rounded(8).border(1).border_color(t.input).bg(t.background)
        .text_size(SIZE.text).text_color(t.foreground));
    const button = (id, label, action, look) => h_flex().id(id).h(36).px(16).items_center().rounded(8).text_size(SIZE.text)
      .when(Boolean(busy), (el) => el.opacity(0.6))
      .when(!busy, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => action(cx))).when(true, look).child(label);
    const main = (el) => el.bg(t.solid).text_color(t.solid_foreground).font_semibold();
    const quiet = (el) => el.text_color(t.muted);
    const close = () => closeOverlay(props().overlay);
    const body = v_flex().p(22).gap(16).bg(t.chrome).text_color(t.foreground)
      .child(div().text_size(SIZE.title).font_semibold().child(bot ? `${botLabel(bot)} 고치기` : "새 봇"));
    if (saved) return body
      .child(div().text_size(SIZE.text).child("저장했어요. 봇을 다시 켜야 새 설정으로 돌아요."))
      .when(Boolean(error), (el) => el.child(div().text_size(SIZE.small).text_color(t.blocked).child(`✕ ${error}`)))
      .child(h_flex().gap(8).justify_end()
        .child(button("bot-later", "나중에", close, quiet))
        .child(button("bot-restart", busy ?? "다시 켜기", (cx) => this.run(cx, "restart"), main)));
    const engine = ([k, label]) => {
      const on = this.agent === k;
      return h_flex().id(`bot-engine-${k}`).flex_1().min_w(0).h(38).px(10).gap(7).items_center().rounded(8).border(1)
        .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.background)
        .text_size(SIZE.small).text_color(on ? t.foreground : t.muted).cursor_pointer().hover((s) => s.border_color(on ? t.accent : t.input))
        .on_click((_e, cx) => {
          if (!on) this.inputs.model.set_value(k === bot?.agent ? bot.model ?? "" : "");
          this.agent = k;
          cx.notify();
        })
        .child(div().flex_none().font_bold().text_color(on ? t.accent : t.dim).child(on ? "◉" : "○"))
        .child(div().min_w(0).truncate().when(on, (el) => el.font_semibold()).child(label));
    };
    return body
      .child(field("이름", "label"))
      .child(field("무슨 일을 시킬까요?", "role"))
      .when(!bot, (el) => el.child(div().text_size(SIZE.small).text_color(t.muted).child("켜지면 봇이 먼저 인사하고, 모자란 것만 물어봐요.")))
      .child(div().id("bot-more").text_size(SIZE.small).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.more = !this.more; cx.notify(); }).child(this.more ? "▾ 엔진 · 모델 · 폴더 · 사진" : "▸ 엔진 · 모델 · 폴더 · 사진"))
      .when(this.more, (el) => el
        .child(v_flex().gap(6).child(div().text_size(SIZE.small).font_medium().child("엔진"))
          .child(h_flex().gap(8).children(Object.entries(ENGINE).map(engine))))
        .child(field("모델", "model"))
        .child(field("작업 폴더", "workdir"))
        .child(field("사진 · PNG 파일 경로", "photo")))
      .when(removing, (el) => el.child(div().text_size(SIZE.small).text_color(t.blocked)
        .child(`이 봇을 끄고 지울까요? 대화와 기억은 남아 있어서 deep bot restore ${bot.name}로 되살릴 수 있어요.`)))
      .when(Boolean(error), (el) => el.child(div().text_size(SIZE.small).text_color(t.blocked).child(`✕ ${error}`)))
      .child(h_flex().gap(8).items_center()
        .when(Boolean(bot), (el) => el.child(button("bot-remove", removing ? "정말 지우기" : "지우기", (cx) => this.run(cx, "remove"), (x) => x.text_color(t.blocked))))
        .child(div().flex_1())
        .child(button("bot-cancel", "취소", close, quiet))
        .child(button("bot-save", busy ?? (bot ? "저장" : "만들고 켜기"), (cx) => this.run(cx, "save"), main)));
  }
}
