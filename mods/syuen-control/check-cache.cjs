const assert = require("node:assert/strict");
const {panelCache, panels, selection} = require("./control.js");
const spaces = [
  {id:"bots",folder:"/bots",tabs:[{id:"control",name:"라피"}]},
  {id:"repo",folder:"/repo",active:true,tabs:[{id:"root",active:true},{id:"ui"}]},
  {id:"other",folder:"/other",tabs:[{id:"otherRoot",active:true}]}
];
const terms = ["ta","tb","tx","ty","tz"].map((address,i)=>({
  address, state:"live", name:["a","b","ui","server","desk"][i], labels:{}
}));
const panes = terms.map((t,i)=>({
  terminal:t.address,tab:["control","control","ui","server","otherRoot"][i],
  cwd:i<2?"/bots/rapi":"/repo",app:"codex"
}));
const registry = {
  ui:{terminal:"tx",bot:"rapi",repo:"/repo"},
  server:{terminal:"ty",bot:"rapi",repo:"/repo"},
  desk:{terminal:"tz",bot:"rapi",repo:"/other"}
};
terms[2].labels["hb.controller"]="ta";
terms[3].labels["hb.controller"]="tb";
terms[4].labels["hb.controller"]="ta";
const cache=panelCache();
let manual;
const choice=id=>id==="tx" ? manual : null;
function read() {
  const args = [...structuredClone([spaces,terms,registry,"/bots",panes]),choice];
  const rows = cache(...args);
  assert.deepEqual(rows,panels(...args));
  return rows;
}
const base=read();
const visible=()=>[...selection(read(),spaces,panes).values()].flat().map(j=>j.id);
assert.deepEqual(visible(),["tx","ty"]);
spaces[1].tabs[0].active=false;
spaces[1].tabs[1].active=true;
terms[2].title="new output";
terms[2].status="working";
panes[0].focused=true;
assert.equal(read(),base);
assert.deepEqual(visible(),["tx"]);
spaces[1].active=false;
spaces[2].active=true;
assert.equal(read(),base);
assert.deepEqual(visible(),["tz"]);
let last=base;
function changed(fn) {
  fn();
  const rows=read();
  assert.notEqual(rows,last);
  assert.equal(read(),rows);
  last=rows;
}
changed(()=>{manual="tb"});
changed(()=>{manual=null});
changed(()=>{delete terms[2].labels["hb.controller"]});
changed(()=>{terms[2].parent="tb"});
changed(()=>{spaces[0].tabs[0].name="Rapi"});
changed(()=>{panes[0].cwd="/bots/syuen"});
changed(()=>{terms[0].labels["hb.bot"]="rapi"});
changed(()=>{registry.ui.repo="/other"});
changed(()=>{terms[2].name="reused"});
changed(()=>{terms[2].state="gone"});
console.log("panel cache OK");
