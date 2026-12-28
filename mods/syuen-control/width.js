// Dragging the divider may change both weights. Save the ratio, not a screen width.
export function widthMemory(read, save, run) {
  let current, last, timer, flush;
  return (space, body, dock, cx) => {
    const main = body.children.find(n => n.id === "work-main");
    const left = main?.size?.weight ?? 1;
    const right = dock?.size?.weight;
    if (!space || !right || !left || main?.size?.px) {
      flush?.();
      current = null;
      return;
    }
    const key = "hb.width." + JSON.stringify([space.machine || "",space.folder]);
    const ratio = right / left;
    if (current !== key) {
      flush?.();
      current = key;
      const stored = read(key);
      last = Number.isFinite(stored) && stored > 0 ? stored : 0.7;
      if (Math.abs(last - ratio) > 0.00001)
        run("layout.resize", {id:dock.id,weight:last * left});
      return;
    }
    if (Math.abs(last - ratio) <= 0.00001) return;
    last = ratio;
    timer?.cancel();
    flush = () => {
      timer?.cancel();
      timer = flush = null;
      if (read(key) !== ratio) save(key,ratio);
    };
    timer = cx.timer.after(220, flush);
  };
}
