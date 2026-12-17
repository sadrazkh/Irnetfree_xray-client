'use strict';
const fs = require('node:fs');
const path = '/etc/irnetfree-tproxy.json';
const store = '/etc/irnetfree/store.json';
const sessions = '/etc/irnetfree/lan-sessions.json';
const read = p => JSON.parse(fs.readFileSync(p,'utf8'));
const validId = id => typeof id === 'string' && /^(?!(?:__proto__|constructor|prototype)$)[\w-]{1,128}$/.test(id);
function choices(lan) {
  return (lan?.users || []).filter(u => validId(u.id) && u.enabled!==false &&
    u.target!=='direct' && u.target!=='block').map(u => ({
    id:u.id, label:u.voucher ? 'Voucher · '+u.id : String(u.username || u.name || u.id).slice(0,100)
  }));
}
function validate(input, users) {
  if(input.mode==='all') return {mode:'all',ids:[]};
  if(input.mode!=='selected' || !Array.isArray(input.ids) || !input.ids.length ||
    input.ids.length>128 || input.ids.some(id=>!validId(id)||!users.some(u=>u.id===id)))
    throw new Error('Invalid selection');
  return {mode:'selected',ids:[...new Set(input.ids)].sort()};
}
function load() {
  if(!fs.existsSync(path)) return {mode:'all',ids:[]};
  const saved=read(path);
  if(saved.mode!=='all' && (saved.mode!=='selected' || !Array.isArray(saved.ids) || !saved.ids.every(validId)))
    throw new Error('Invalid TProxy scope');
  return saved;
}
// Match identity via the same administrative assignments and live sessions
// as bindingsOf(). Never infer identity from a changeable lu-tp-N index.
function selectedMacs(scope, lan, logins, now) {
  if(scope.mode==='all') return null;
  const selected=new Set(choices(lan).map(u=>u.id).filter(id=>scope.ids.includes(id)));
  const assigned=new Map();
  for(const d of lan.devices || []) {
    if(d.blocked || d.userId) assigned.set(String(d.mac).toLowerCase(),d.blocked ? '' : d.userId);
  }
  for(const [address, session] of Object.entries(logins)) {
    const mac=address.toLowerCase();
    if(!assigned.has(mac) && session?.until>now) assigned.set(mac,session.userId);
  }
  return [...assigned].filter(([mac,id])=>selected.has(id) && /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac))
    .map(([mac])=>mac).sort();
}
function live() {
  const s=load();
  if(s.mode==='all') return null;
  return selectedMacs(s,read(store).lanUsers,fs.existsSync(sessions)?read(sessions):{},Date.now());
}
function request(method) {
  const users=choices(read(store).lanUsers);
  if(method==='options') return {ok:true,users,...load()};
  if(method!=='save') throw new Error('Unknown action');
  const req=JSON.parse(fs.readFileSync(0,'utf8'));
  if(typeof req.selection!=='string' || req.selection.length>20000) throw new Error('Invalid request');
  const next=validate(JSON.parse(req.selection),users);
  const tmp=path+'.'+process.pid+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(next)+'\n',{mode:0o600,flag:'wx'});
  fs.renameSync(tmp,path);
  return {ok:true,...next};
}
if(require.main===module) {
  try { console.log(JSON.stringify(request(process.argv[2]))); }
  catch { console.log(JSON.stringify({ok:false})); }
}
module.exports={choices,validate,selectedMacs,live};
