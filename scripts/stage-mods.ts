import { cpSync, existsSync, mkdirSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

// Build fresh bundles. Never copy config, credentials, tests or personal avatars.
const root = resolve(import.meta.dir, "..");
const base = join(root, "dist");
mkdirSync(base, {recursive:true});
const stage = mkdtempSync(join(base, "herdr-"));
try {
  for (const name of ["xforce-side", "t3-agents", "syuen-control"]) {
    const src = join(root, "mods", name);
    const target = join(stage, name);
    mkdirSync(target);
    for (const file of readdirSync(src)) {
      if (file === "mod.json" || file === "icons" ||
          (/\.m?js$/.test(file) && !file.endsWith(".test.js") && !file.startsWith("check-"))) {
        cpSync(join(src,file), join(target,file), {recursive:true});
      }
    }
    for (const required of ["main.js", "mod.json"]) {
      if (!existsSync(join(target,required))) throw Error(name+" missing "+required);
    }
    if (process.argv.includes("--check")) {
      const result = Bun.spawnSync(["herdr-app","check",target], {stdout:"inherit",stderr:"inherit"});
      if (result.exitCode !== 0) throw Error(name+" failed Herdr validation");
    }
  }
  console.log(stage);
} catch (error) {
  rmSync(stage, {recursive:true,force:true});
  throw error;
}
