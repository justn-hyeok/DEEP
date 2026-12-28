// Empty text is a valid result. Leave failures uncached so the next poll can retry.
export async function loadNeedBody(cache, item, query) {
  if (!item || cache.has(item.id)) return;
  const {id,kind} = item;
  cache.set(id,null);
  try {
    const result = kind === "question"
      ? (await query(["thread",id])).find(row => row.id === id)
      : await query(["gate","show",id]);
    if (typeof result?.body !== "string") throw new Error("Missing body");
    if (cache.has(id)) cache.set(id,result.body);
  } catch {
    cache.delete(id);
  }
}
