// A workspace description is for people. Don't pass it to a shell, model or bot config.
function key(cfg,name) {
  return "purpose:"+JSON.stringify([cfg.machine || null,cfg.home,name]);
}
export function purpose(cfg,name,store=localStorage) {
  return store.getItem(key(cfg,name)) || "";
}
export function validatePurpose(input) {
  const value=input.trim();
  if (/[\r\n\u0000-\u001f]/.test(value) || Array.from(value).length>100)
    throw Error("봇 용도는 한 줄로 100자까지 적어 주세요");
  return value;
}
export function savePurpose(cfg,name,input,store=localStorage) {
  const value=validatePurpose(input);
  store.setItem(key(cfg,name),value);
}
