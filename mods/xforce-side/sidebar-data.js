// Keep the previous remote helper contract. Older binaries can lack ui-batch.
export async function sidebarData(cfg, query) {
  if (cfg.batch || cfg.hb_bin) {
    try {
      const data = await query(["ui-batch"]);
      if (cfg.hb_bin && !("transfers" in data))
        data.transfers = await query(["split","list"]).catch(() => null);
      return data;
    } catch (e) {
      if (cfg.batch || !/invalid choice.*ui-batch|unknown command.*ui-batch/i.test(String(e))) throw e;
    }
  }
  const [bots,needs,autos,tasks,recent,transfers] = await Promise.all([
    query(["bot","list"]), query(["needs-you"]), query(["automations","list"]),
    query(["task","list"]), query(["task","recent","--limit","50"]).catch(() => []),
    cfg.hb_bin ? query(["split","list"]).catch(() => null) : null,
  ]);
  return {bots,needs,autos,tasks,recent,transfers};
}

// A timer and a folder notification can arrive during the same refresh.
export function coalesce(refresh) {
  let running, next;
  return cx => {
    next = cx;
    return running ??= (async () => {
      try {
        do {
          const current = next;
          next = undefined;
          await refresh(current);
        } while (next !== undefined);
      } finally { running = undefined; }
    })();
  };
}
