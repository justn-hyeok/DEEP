const {deepStrictEqual:eq}=require("node:assert/strict");
const {panels,selection}=require("./control.js");
const {dock,matches,display,find}=require("./dock.js");
const home="/bots";
const spaces=[{id:"bots",folder:home,tabs:[{id:"b",name:"라피"}]},
 {id:"repo",folder:"/repo",active:true,tabs:[{id:"root",active:true},{id:"ui"},{id:"server"}]}];
const terms=["ta","tb","tx","ty"].map((address,i)=>({address,state:"live",labels:i<2?{}:{"hb.worker":i===2?"ui":"server"}}));
const panes=terms.map(({address},i)=>({terminal:address,tab:["b","b","ui","server"][i],cwd:i<2?"/bots/rapi":"/repo",app:"codex"}));
const registry={ui:{bot:"rapi",repo:"/repo",terminal:"tx"},server:{bot:"rapi",repo:"/repo",terminal:"ty"}};
const build=(choice=()=>null)=>panels(spaces,terms,registry,home,panes,choice);
function read(choice) {
 const rows=build(choice), visible=selection(rows,spaces,panes);
 return rows.filter(r=>visible.has(r.id));
}
eq(read().map(r=>r.terminal),[null,null]);
eq(read(()=> "ta").length,1);
terms[2].labels["hb.controller"]="ta";
terms[3].labels["hb.controller"]="tb";
eq(read().map(r=>r.terminal),["ta","tb"]);
const base=build(), tree=dock(base,undefined,selection(base,spaces,panes));
const select=(id)=>spaces[1].tabs.forEach(tab=>tab.active=tab.id===id);
const visible=()=>tree.hidden?[]:tree.children.filter(c=>!c.hidden).map(c=>c.children[1].content.terminal);
for (const id of ["ui","server","root","server","ui","root"]) {
  select(id);
  const rows=build();
  eq(matches(tree,rows),true);
  const update=run=>display(tree,rows,selection(rows,spaces,panes),run);
  update((cmd,{id})=>{find(tree,id).hidden=cmd==="layout.hide"});
  eq(visible(),id==="ui"?["ta"]:id==="server"?["tb"]:["ta","tb"]);
  update(()=>{throw Error("Redundant update")});
}
terms[3].labels["hb.controller"]="ta";
eq(build().length,1);
eq(matches(tree,build()),false);
select("server");
eq(selection(build(),spaces,panes).get("ta")[0].name,"server");
terms[3].labels["hb.controller"]="tb";
select("root");
spaces[1].tabs[0].active=false;
spaces[1].tabs[1].active=true;
eq(read().map(r=>r.terminal),["ta"]);
terms[0].state="gone";
eq(read()[0].terminal,null);
spaces[1].active=false;
spaces[0].active=true;
eq(read(),[]);
spaces[0].active=false;
spaces[1].active=true;
spaces[1].machine="other";
eq(read(),[]);
console.log("controller routing OK");
