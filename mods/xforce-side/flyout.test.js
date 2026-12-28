import {expect, test} from "bun:test";
import {readFileSync} from "node:fs";

const source = readFileSync(new URL("./main.js", import.meta.url), "utf8");
const methods = source.slice(source.indexOf("  flyMove("), source.indexOf("  async talk("));
const Panel = Function("return class {" + methods + "}")();

function fixture() {
  const panel = new Panel(), timers = [];
  const cx = {notify() {}, timer: {after(ms, fn) {
    expect(ms).toBe(240);
    const timer = {fire: () => fn(cx), cancel() { this.cancelled = true; }};
    timers.push(timer);
    return timer;
  }}};
  const move = (part, x, y) => panel.flyMove("a", part,
    {local_position: {x,y}, bounds: {width:100,height:80}}, cx);
  panel.flyHover("a", "trigger", true, cx);
  return {panel, timers, cx, move};
}

test("missing hover exits and continued terminal movement close the popup once", () => {
  for (const [x,y] of [[-1,2],[100,2],[2,-1],[2,80]]) {
    const {panel, timers, move} = fixture();
    move("body", 10, 10);
    move("trigger", 120, 5);
    move("body", x, y);
    move("body", 50, 200);
    expect(timers).toHaveLength(1);
    expect(timers[0].cancelled).toBeFalsy();
    timers[0].fire();
    expect(panel.fly).toBeNull();
  }
});

test("crossing the gap cancels close and late events cannot replace another bot", () => {
  const {panel, timers, cx, move} = fixture();
  move("trigger", -1, 1);
  move("body", 0, 0);
  expect(timers[0].cancelled).toBe(true);
  panel.flyHover("b", "trigger", true, cx);
  panel.flyHover("a", "body", true, cx);
  timers[0].fire();
  expect(panel.fly.name).toBe("b");
});

test("locked and detail popups survive outside movement", () => {
  const {panel, timers, move} = fixture();
  panel.fly = {name:"a", locked:true};
  move("body", -1, 2);
  panel.detail = {};
  move("body", 1, 2);
  expect(panel.fly.locked).toBe(true);
  expect(timers).toHaveLength(0);
});
