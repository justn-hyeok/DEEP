// Display only. Ignore scaffolding, commands and lines likely to contain credentials.
export function shortTitle(value) {
  if (typeof value !== "string") return "";
  const line=value.trim().split(/[\r\n]/,1)[0];
  if (/https?:|[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|[\x60$@=;<>\\]|(?:^|\s)(?:--?|[~./]*\/)|(?:password|passwd|token|secret|credential|api[ _-]?key|bearer|비밀번호|비번|인증키|토큰|암호)|[a-z0-9_-]{24,}|\d{7}/i.test(line)) return "";
  const s=line.replace(/^[^\p{L}\p{N}]+/u,"").split(/\s+\|\s+/)[0].trim()
    .replace(/^(?:(?:일단|이제|우리|혹시|좀|그럼|저기)\s+)+/,"")
    .replace(/\s*(?:해\s*줘|해\s*주세요|부탁해|해보자|해보셈|해봐|해주세요|ㄱㄱ|좀)[.!?~ ]*$/,"")
    .replace(/\s+/g," ").trim();
  if (!s || /^(?:codex|claude(?: code)?|gemini|antigravity|deep|bots?|new (?:chat|session)|새 대화|안녕|ㅇㅇ|ㄱㄱ|t\w*\d+|\d+)$/i.test(s) ||
    /^(?:sudo|env|curl|ssh|git|bash|zsh|npm|bun|node|python3?|hb|deep|cd|export)\s/i.test(s)) return "";
  const chars=Array.from(s);
  if(chars.length<=28) return s;
  const cut=chars.slice(0,27).join("");
  return (cut.lastIndexOf(" ")>=17 ? cut.slice(0,cut.lastIndexOf(" ")) : cut)+"…";
}

export function firstTitle(events) {
  const prompt=events.find(e=>e.kind==="prompt" && !e.synthetic && e.text?.trim());
  return shortTitle(prompt?.text);
}

// Called by the existing sidebar refresh, without another background process.
export function titleDue(last,now) {
  return last == null || now < last || now-last >= 10*60*1000;
}

export function latestTitle(events) {
  for(let i=events.length-1;i>=0;i--) {
    const e=events[i];
    if(e.kind!=="prompt" || e.synthetic) continue;
    const title=shortTitle(e.text);
    if(title && !/^(?:[ㄱ-ㅎ]+|네|응|그래|좋아|오케이|가자|계속|진행|해보자|다시|ok|yes|go)[.!?~ ]*$/i.test(title)) return title;
  }
  return "";
}
