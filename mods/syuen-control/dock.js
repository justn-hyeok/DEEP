export const dockId = "hb-control";
export function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
}

export function dock(rows, size, visible) {
  const children = rows.map(w => {
    const id = "hb-control-" + encodeURIComponent(w.terminal || w.id);
    const title = { id: id + "-title", type: "block", content: {mod:"syuen-control",props:w} };
    const hidden = !visible.has(w.id);
    if (!w.terminal) return {...title, hidden, size:{px: 36}};
    return {id, hidden, type:"column", resizable:false, children:[
      {...title, size:{px:30}},
      {id:id+"-view",type:"block",content:{terminal:w.terminal},focus:{border:{width:2,color:"accent"}}}
    ]};
  });
  return { id:dockId, hidden:!visible.size, type:"column", gap:6, children, size:size || {weight:0.7} };
}

export function matches(node, rows) {
  return node?.children?.length === rows.length && node.children.every((cell,i) => {
    const title = (cell.children?.[0] ?? cell).content.props, w = rows[i];
    return title.terminal === w.terminal && title.name === w.name && title.id === w.id &&
      title.options.join() === w.options.join() && title.jobs?.length === w.jobs.length &&
      title.jobs.every((j,k) => j.id === w.jobs[k].id && j.name === w.jobs[k].name && j.space === w.jobs[k].space);
  });
}

export function display(node, rows, visible, run) {
  const toggle = (item, show) => {
    if (!!item.hidden === show) run(show ? "layout.show" : "layout.hide", {id:item.id});
  };
  if (visible.size) node.children.forEach((cell,i) => toggle(cell, visible.has(rows[i].id)));
  toggle(node, visible.size > 0);
}
