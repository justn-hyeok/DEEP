// Explicit terminal links win. Reusing a worker's name must not pick a random ticket.
export function linkedTicket(tasks, active, term, bot) {
  const binding = active.length === 1 ? active[0].worker : null;
  if (binding?.ticket || binding?.runId) {
    const task = tasks.find(k=>k.id === binding.ticket);
    const run = task?.worker_runs?.[binding.name];
    if (!run || !binding.runId || run.runId !== binding.runId || (bot && task.owner !== bot)) return null;
    return term(run.terminal) === active[0].id ? task : null;
  }
  const ids = new Set(active.map(a => a.id));
  const names = new Set(active.map(a => a.worker?.name).filter(Boolean));
  const direct = [], named = [];
  for (const k of tasks) {
    if (k.status !== "doing" || (bot && k.owner !== bot)) continue;
    if (k.links?.some(l => l.startsWith("terminal:") && ids.has(term(l.slice(9))))) direct.push(k);
    else if (k.links?.some(l => l.startsWith("worker:") && names.has(l.slice(7)))) named.push(k);
  }
  const matches = direct.length ? direct : named;
  return matches.length === 1 ? matches[0] : null;
}

const phasePattern = /^(회귀 검사|회귀 시험|회귀 테스트|단위 테스트|코드 검토|화면 검증|빌드|테스트|분석|설계|조사|검토|구현|재현|수정|검사|검증|리뷰|시험|정리|문서화|렌더링)(?=$|[\s·:,])/;
const tags = { "시작": "시작", "진행": "", "단계완료": "단계 완료", "완료 보고": "완료 보고", "완료": "완료 보고", "중단": "중단 보고", "BLOCKED": "확인 요청" };

function fraction(current, total) {
  if (Number.isSafeInteger(current) && Number.isSafeInteger(total) && current >= 0 && current <= total && total > 0) return current + "/" + total;
}

// No comment text, terminal screen, prompts or command lines cross the mod boundary.
export function jobUpdates(recent, previous = []) {
  const result = [];
  for (const item of recent ?? []) {
    if (item.kind !== "comment") continue;
    const at = Date.parse(item.ts);
    if (!Number.isFinite(at)) continue;
    const [, tag, body] = /^\[([^\]]+)\]\s*(.*)$/.exec(item.text ?? "") ?? [];
    const stage = tag === "진행" || tag === "시작" ? phasePattern.exec(body)?.[1] : null;
    const phase = stage ?? (Object.hasOwn(tags, tag) ? tags[tag] : null);
    const numbers = stage && /^(\d{1,6})(?:\/(\d{1,6})|%)(?:$|[\s·,])/.exec(body.slice(stage.length).trim());
    let progress;
    if (numbers?.[2]) progress = fraction(+numbers[1], +numbers[2]);
    else if (numbers && +numbers[1] <= 100) progress = +numbers[1] + "%";
    const resumeAt = tag === "BLOCKED" && /재개/.test(body) && /\b([01]\d|2[0-3]):[0-5]\d\b/.exec(body)?.[0];
    result.push({ at, runId:item.runId, worker: item.who, task: item.task, phase, progress, resumeAt });
  }
  // Another worker can fill the recent feed. Keep the last structured report per task and worker.
  const seen = new Set();
  return [...result, ...previous].sort((a,b) => b.at - a.at).filter(item => {
    const key = JSON.stringify([item.task,item.worker,item.runId]);
    if (seen.has(key) || item.at > Date.now()) return false;
    seen.add(key);
    return true;
  }).slice(0, 100);
}

function jobDetails(job, task, updates, autos = []) {
  if (!task) return job;
  const title = task.title?.split(/[\r\n]/)[0].trim().slice(0, 100);
  const start = Math.max(job.started || 0, job.state === "working" ? job.since || 0 : 0);
  const update = job.kind === "worker" && start > 0 && updates.find(u => u.task === task.id &&
    u.worker === job.name && (!job.runId || job.runId === u.runId) && u.at >= start && u.at <= Date.now());
  let phase = update?.phase || phasePattern.exec(task.stage ?? "")?.[1];
  if (phase === "확인 요청" && !task.needs_you) phase = "중단 보고";
  const progress = job.state === "working" ? update?.progress ?? fraction(task.progress?.current, task.progress?.total) : undefined;
  const ended = job.state === "idle" || job.state === "done";
  if (ended && update?.resumeAt && task.needs_you === false && !task.waiting_on && !task.blocked_by?.length) {
    const scheduled = autos.some(a => {
      if (!a.enabled || a.daemon_down || !(Date.parse(a.next) > Date.now()) || a.next.slice(11,16) !== update.resumeAt) return false;
      const ids = (a.body ?? "").match(/[a-zA-Z0-9_-]+/g) ?? [];
      return ids.includes(task.id) && ids.includes(job.name) && /재개/.test(a.body);
    });
    if (scheduled) {
      const resume = "재개 대기 " + update.resumeAt;
      return { ...job, state: "idle", title, phase: resume, resume, updatedAt: update.at };
    }
  }
  const state = ended && phase === "중단 보고" ? "paused" : ended && phase === "확인 요청" ? "blocked" : job.state;
  return { ...job, state, title, phase, progress, updatedAt: update?.at };
}

export function workerDetails(worker, tasks, updates, term, autos) {
  const task = linkedTicket(tasks, [{ id: worker.id, worker }], term, worker.bot);
  const job = jobDetails({ ...worker, kind: "worker" }, task, updates, autos);
  if (!task) {
    delete job.ticket;
    delete job.runId;
    return job;
  }
  const state = task.worker_runs?.[worker.name]?.state;
  const outcome = {review:"검토 대기", blocked:"막힘", stopped:"종료"}[state];
  return { ...job, ticket:task.id, outcome:worker.runId ? outcome : undefined };
}

export function spaceJobs(rows, live, tasks, updates, term, botTerms, botSpaces) {
  const jobs = new Map();
  for (const row of rows.values()) for (const worker of row.jobs) {
    jobs.set(worker.id, worker.kind === "worker" ? worker : workerDetails(worker, tasks, updates, term));
  }
  for (const a of live) {
    const id = a.address;
    if (jobs.has(id) || botTerms.has(id) || botSpaces.includes(a.space)) continue;
    const task = linkedTicket(tasks, [{ id }], term);
    const name = (a.program?.name || a.app || "에이전트") + " · " + id;
    jobs.set(id, jobDetails({ id, name, space: a.space, kind: "agent", state: a.status, since: a.since }, task, updates));
  }
  return [...jobs.values()];
}
