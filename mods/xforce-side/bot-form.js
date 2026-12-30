import { purpose } from "./purpose.js";

// Bots without config.colors keep one of these by name. Each is [stripe, text].
const COLORS = ["#F6BF72","#F99AD5","#BCCF78","#97AEFF","#6CC7C0","#C9A2F2"];
export const botColors = (cfg, name) => {
  const own = cfg.colors?.[name];
  if (own) return own;
  const color = COLORS[[...name].reduce((h,c) => (h*31 + c.codePointAt(0)) >>> 0, 0) % COLORS.length];
  return [color, color];
};

/** The bot's job. Older bots only have the note this Mac kept. */
export const roleOf = (cfg, b) => b.role || purpose(cfg, b.name);

/**
 * What the form asks deep to do: args to run (null when nothing changed) and a photo to copy.
 * @param was the bot being changed, or null for a new one
 */
export function botRequest(was, form, home) {
  const f = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()]));
  if (!f.label) throw Error("이름을 적어 주세요");
  if (f.label.startsWith("-")) throw Error("이름은 -로 시작할 수 없어요");
  const path = (x) => x.replace(/^~(?=\/|$)/, home);
  const photo = f.photo ? path(f.photo) : null;
  if (photo && !/^\/.*\.png$/i.test(photo)) throw Error("사진은 PNG 파일의 전체 경로로 적어 주세요");
  const old = was ? { label: was.displayName || was.name, role: was.role ?? "", agent: was.agent, model: was.model ?? "", workdir: was.workdir ?? "" }
    : { label: f.label, role: "", agent: "", model: "", workdir: "" };
  const next = { ...f, workdir: f.workdir && path(f.workdir) };
  // An emptied model means the engine's default, which deep picks when the engine is named without a model.
  if (was && !next.model && old.model && next.agent === old.agent) throw Error("모델은 비울 수 없어요. 다른 모델 이름을 적어 주세요");
  const flags = ["label", "role", "agent", "model", "workdir"].filter((k) => next[k] !== old[k] && !(k === "model" && !next.model))
    .map((k) => `--${k}=${next[k]}`);
  if (was && next.agent !== old.agent) {
    // Not every engine takes the bot's old effort, and Codex cannot be the inbox bot.
    if (!["low", "medium", "high", "xhigh"].includes(was.effort)) flags.push("--effort=medium");
    if (next.agent === "codex" && was.delivery === "inbox") flags.push("--delivery=push");
  }
  const args = was ? (flags.length ? ["bot", "edit", was.name, ...flags] : null) : ["bot", "create", f.label, ...flags];
  return { args, photo };
}

const text = (e) => e instanceof Error ? e.message : String(e);

/** The bot dialog without its looks. save, restart and remove resolve true when the dialog is done. */
export class BotForm {
  /** @param deps hb(args), copyPhoto(id, path), dropNote(id), changed(), home */
  constructor({ bot, bots }, deps) {
    Object.assign(this, { bot, bots, deps, busy: null, error: null, saved: false, removing: false });
  }

  async work(busy, step, job) {
    if (this.busy) return false;
    this.busy = busy;
    this.error = null;
    this.step = step;
    this.deps.changed();
    try { return await job(); }
    catch (e) { this.error = `${this.step} · ${text(e)}`; return false; }
    finally { this.busy = null; this.deps.changed(); }
  }

  save(form) {
    const was = this.bot, { hb, copyPhoto, dropNote, home, changed } = this.deps;
    return this.work(was ? "저장하는 중…" : "만드는 중…", was ? "저장하지 못했어요" : "만들지 못했어요", async () => {
      const taken = form.label.trim();
      // deep bot create changes a bot that exists, so a new one must never reach it with a name in use.
      if (this.bots.some((b) => b.name !== was?.name && (b.name === taken || b.displayName === taken))) throw Error(`이름 ${taken}은 이미 있어요`);
      const { args, photo } = botRequest(was, form, home);
      const bot = args ? await hb(args) : was;
      if (was) dropNote(was.name);
      try {
        if (photo) {
          this.step = "봇은 저장했지만 사진을 넣지 못했어요";
          await copyPhoto(bot.name, photo);
        }
        if (!was) {
          this.step = "봇은 만들었지만 켜지 못했어요";
          this.busy = "켜는 중…";
          changed();
          await hb(["bot", "up", bot.name]);
        }
      } catch (e) {
        this.bot = bot; // pressing again changes this bot, never makes a second
        throw e;
      }
      this.saved = Boolean(was && bot.restart_needed);
      return !this.saved;
    });
  }

  restart() {
    return this.work("다시 켜는 중…", "다시 켜지 못했어요", async () => { await this.deps.hb(["bot", "restart", this.bot.name]); return true; });
  }

  /** The first press asks. deep keeps the folder in _trash, so deep bot restore brings it back. */
  async remove() {
    if (!this.removing) { this.removing = true; this.deps.changed(); return false; }
    return this.work("지우는 중…", "지우지 못했어요", async () => { await this.deps.hb(["bot", "remove", this.bot.name, "--force"]); return true; });
  }
}
