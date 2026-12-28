export function sameSource(t, source) {
  if (t?.state !== "live" || t.address !== source.terminal || t.created_ms !== source.created || t.labels?.["hb.worker"]) return false;
  const thread = t.labels?.["revive.session"] || t.labels?.["hb.thread"];
  if (thread && source.thread && thread !== source.thread) return false;
  if (source.pid) return (!t.foreground?.pid || t.foreground.pid === source.pid) &&
    (t.pid ? t.pid === source.rootPid : t.foreground?.pid === source.pid);
  return !!thread && thread === source.thread;
}

export function requestArgs(t, row, space) {
  const thread = t?.labels?.["revive.session"] || t?.labels?.["hb.thread"];
  const pid = t?.foreground?.pid || t?.pid;
  if (!t || t.state !== "live" || !/^t[a-z0-9]+$/.test(t.address) || !Number.isSafeInteger(t.created_ms) ||
      !Number.isSafeInteger(t.turn) || t.labels?.["hb.worker"] || (row && !sameSource(t,row.source))) return;
  return ["split","request",t.address,"--created",String(t.created_ms),"--turn",String(t.turn),
    ...(Number.isSafeInteger(pid) ? ["--pid",String(pid)] : []),
    ...(/^[a-f0-9-]{36}$/i.test(thread) ? ["--thread",thread] : []),
    ...(row ? ["--resume",row.id] : []), ...(space ? ["--space",space] : [])];
}

export function targetView(row, target, terms, spaces) {
  const t = terms.find(t => t.address === target.terminal && t.created_ms === target.created && t.state === "live" &&
    t.labels?.["hb.worker"] === target.name && (!row.owner || t.labels["hb.split"] === row.id));
  const space = spaces.find(s => s.id === target.space);
  const tab = space?.tabs?.find(tab => tab.id === target.tab);
  const done = target.tickets.length && target.tickets.every(id => row.status?.[id] === "done");
  const phase = {preparing:"분리 준비 중", waiting:"작업 중 · 보류", choose:"목적지 선택",
    launching:"인수 대기", cancelled:"인계 취소", check:"확인 필요"};
  const state = {working:"작업 중", idle:"대기", done:"응답 완료", blocked:"확인 필요", live:"시작 중"};
  const label = done ? "완료" : t?.status === "blocked" ? "확인 필요" :
    row.phase === "launching" && !t ? "실행 확인 필요" : phase[row.phase] ?? (t && state[t.status]) ?? "확인 필요";
  return {open:t?.address, label, location:[space?.name || target.space, tab?.name || target.tab, target.terminal].filter(Boolean).join(" · ")};
}
