// Invoked only by an explicit click. Resolve the latest binding before opening a tab.
export async function openConversation(side, bot, id, {hc,run,agents}) {
  const c = side.cfg;
  const fresh = (await side.hb(["bot","list"])).find(b => b.name === bot);
  if (!fresh) throw Error("봇을 찾을 수 없어요");
  let row = id && fresh.conversations?.find(s => s.id === id);
  if (id && !row) throw Error("이미 닫힌 대화예요");
  if (!id) row = await side.hb(["session","new",bot]);
  if (row.terminal) {
    const terminal = side.term(row.terminal);
    run(agents().some(a => a.address === terminal) ? "agent.focus" : "terminal.keep", {terminal});
    return;
  }
  if (["working","idle","done"].includes(row.state)) throw Error("다른 터미널에서 사용 중이에요");
  const result = await hc(["run","--json","--bg","--no-parent","--no-notify","--outlive-parent",
    ...(c.machine ? ["--on",c.machine] : []), "--cwd",fresh.home,"--label","deep.session="+row.id,
    "--","/usr/bin/env","-u","HB_BOT","-u","HB_CHAT","-u","HB_LOCAL_SESSION",
    "HB_HOME="+c.home,c.hb_bin,"talk",row.id]);
  if (result.code) throw Error("대화를 열지 못했어요. 목록에서 다시 열어 주세요");
  const {address} = JSON.parse(result.stdout);
  if (!address) throw Error("터미널 주소가 없어요");
  run("terminal.keep",{terminal:side.term(address),place:"tab"});
}

export function conversationLabel(s) {
  const state = {idle:"입력 대기",working:"응답 중",done:"응답 완료",blocked:"확인 필요",detached:"이어가기"};
  return [s.unread ? "✉ "+s.unread : "", s.title || s.id.slice(0,8), s.turns+"턴", state[s.state]].filter(Boolean).join(" · ");
}
