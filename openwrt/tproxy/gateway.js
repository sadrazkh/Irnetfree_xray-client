'use strict';
const fs = require('node:fs');
const { execFileSync, spawn } = require('node:child_process');
const { profile, bindings, network, rules, cleanupRules, renew, policy, mark, pref, table, check } = require('./plan');
const dir = '/var/run/irnf-tproxy';
const config = '/etc/irnetfree/config.json';
const file = dir + '/profile.json';
const state = dir + '/state';
const mainBin = '/etc/irnetfree/bin';
const opt = { cwd: mainBin, env: { ...process.env, XRAY_LOCATION_ASSET: mainBin, V2RAY_LOCATION_ASSET: mainBin }, stdio: 'ignore' };
const read = f => fs.readFileSync(f, 'utf8');
const exists = fs.existsSync;
function run(bin, args, input) {
  return execFileSync(bin, args, { encoding:'utf8', timeout:3500, input, stdio:['pipe','pipe','pipe'] });
}
function ip(...args) { return run('ip', ['-4', ...args]); }
function nft(...args) { return run('nft', args); }
function batch(text, dry=false) {
  if (text) run('nft', dry ? ['-c','-f','-'] : ['-f','-'], text);
}
function available() { return Math.floor(Number(read('/proc/meminfo').match(/MemAvailable:\s+(\d+)/)?.[1]) / 1024); }
function argsOf(pid) {
  try { return read('/proc/' + pid + '/cmdline').split('\0'); } catch { return []; }
}
function main(pid) {
  const a = argsOf(pid);
  return /^\/(etc\/irnetfree\/bin|usr\/bin)\/xray(-pattn)?$/.test(a[0]) && a.includes(config);
}
function signature() {
  const s = fs.statSync(config);
  return [s.ino,s.size,s.mtimeMs].join('/');
}
function ready(pid, inbounds) {
  if (!pid) return false;
  const fds = new Set(fs.readdirSync('/proc/'+pid+'/fd').map(f => {
    try { return fs.readlinkSync('/proc/'+pid+'/fd/'+f); } catch { return ''; }
  }));
  const ports = new Set();
  for (const l of read('/proc/net/tcp').trim().split('\n')) {
    const a = l.trim().split(/\s+/);
    if (a[3]==='0A' && a[1].startsWith('0100007F:') && fds.has('socket:['+a[9]+']'))
      ports.add(parseInt(a[1].split(':')[1],16));
  }
  return inbounds.every(i => ports.has(i.port));
}
function report(data) {
  fs.writeFileSync(state+'.tmp',JSON.stringify({ ...data, updated:Math.floor(Date.now()/1000), free:available() })+'\n');
  fs.renameSync(state+'.tmp',state);
}
function problem(e) {
  // Never send Xray's stderr, the input config, or the user's addresses to LuCI.
  const text = String(e.stderr || '')+' '+String(e.stdout || '');
  const at = text.match(/stdin:(\d+):(\d+)/);
  if (at) return 'nft line '+at[1]+', column '+at[2];
  if (e.code || e.status!=null || e.signal) return e.code || e.signal || 'exit '+e.status;
  return e instanceof SyntaxError || e instanceof TypeError ? 'invalid input' : e.message;
}
function own(k, value='1') { fs.writeFileSync(dir+'/'+k, value); }
function cleanup() {
  const failed = [];
  for (const [k,fn] of [
    ['nft', () => {
      if (nft('list','tables').includes('table inet irnetfree'))
        batch(cleanupRules(nft('list','table','inet','irnetfree')));
    }],
    ['rule', lan => {
      if (ip('rule','show').split('\n').some(l => l.startsWith(pref+':') && l.includes(mark) && l.includes('lookup '+table)))
        ip('rule','del',...policy(lan).rule);
    }],
    ['route', lan => {
      if (ip('route','show','table','all').includes('table '+table+' '))
        ip('route','del',...policy(lan).route);
    }],
    ['child', pid => {
      if (/^\d+$/.test(pid) && argsOf(pid).includes(file)) process.kill(+pid,'SIGKILL');
    }],
    ['profile.json', () => {}]
  ]) {
    const marker = dir+'/'+k;
    if (!exists(marker)) continue;
    try {
      fn(k==='profile.json' ? '' : read(marker));
      fs.unlinkSync(marker);
    } catch { failed.push(k); }
  }
  return failed;
}
function planFor(inbounds) {
  const base = nft('list','table','inet','irnetfree');
  const net = network(base);
  const routes = bindings(inbounds, tag => JSON.parse(read('/tmp/irnetfree-lu/'+tag+'.json')));
  const macs = require('./scope').live();
  return { base, net, routes, macs, text: rules(net, routes, macs) };
}
function checkPolicy(lan) {
  const current = ip('rule','show');
  check(!current.split('\n').some(l => l.startsWith(pref+':')) && !current.includes('lookup '+table) &&
    !current.includes(mark), 'Policy rule conflict');
  check(!ip('route','show','table','all').includes('table '+table+' '), 'Policy table conflict');
  return policy(lan);
}
function verifyRoute(lan) {
  const addr = ip('addr','show','dev',lan).match(/inet (\d+\.\d+\.\d+\.\d+)\//)?.[1];
  check(addr,'LAN IPv4 unavailable');
  const parts = addr.split('.');
  parts[3] = String(Number(parts[3]) ^ 3);
  const query = ip('route','get','1.1.1.1','from',parts.join('.'),'iif',lan,'mark',mark);
  check(/\blocal\b.*\bdev lo\b/.test(query),'Policy route did not resolve locally');
}
const sleep = n => new Promise(resolve => setTimeout(resolve, n));
let stopping = false;
let child;
let stage;
function finish() {
  const failures = cleanup();
  if (child?.pid && child.exitCode===null && !child.signalCode) child.kill('SIGKILL');
  child = null;
  return failures;
}
async function gateway(dry) {
  stage = 'Gateway';
  const pid = fs.readdirSync('/proc').find(p => /^\d+$/.test(p) && main(p));
  check(pid && exists('/sys/class/net/IRNetFree'), 'Waiting for the whole-network tunnel');
  check(available()>100,'Less than 100 MiB free');
  const bin = argsOf(pid)[0], stamp = signature();
  const copy = profile(JSON.parse(read(config)));
  const initial = planFor(copy.inbounds);
  const { lan } = initial.net;
  check(!cleanupRules(initial.base), 'Existing TProxy chains');
  const cfg = dry ? dir+'/probe-'+process.pid+'.json' : file;
  const { route, rule } = checkPolicy(lan);
  stage = 'Firewall validation';
  batch(initial.text,true);
  stage = 'Xray validation';
  fs.writeFileSync(cfg, JSON.stringify(copy), { mode:0o600, flag:'wx' });
  execFileSync(bin,['run','-test','-c',cfg],{ ...opt, timeout:16000, stdio:['ignore','pipe','pipe'] });
  stage = 'Listeners';
  child = spawn(bin,['run','-c',cfg],opt);
  let failed = false;
  child.once('error', () => { failed=true; });
  if (!dry && child.pid) own('child',String(child.pid));
  for (let i=0;i<80;i++) {
    await sleep(150);
    check(!stopping && !failed && child.exitCode===null && !child.signalCode, 'Listener exited');
    if (ready(child.pid,copy.inbounds)) break;
  }
  check(ready(child.pid,copy.inbounds),'Listener timed out');
  fs.unlinkSync(cfg);
  const listeners = copy.inbounds.length;
  if (dry) return { message:'Preflight passed', listeners, addresses:initial.routes.length };
  stage = 'Policy routing';
  check(main(pid) && stamp===signature() && !stopping,'Profile changed');
  checkPolicy(lan);
  ip('route','add',...route); own('route',lan);
  ip('rule','add',...rule); own('rule',lan);
  verifyRoute(lan);
  // Refresh only our two chains and timeout set in one nft transaction. A
  // parent table replacement drops our hooks and restores ordinary TUN.
  let previous, renewed=0, baseline=0, previousCount=0;
  while (!stopping) {
    stage='Monitoring';
    check(main(pid) && exists('/sys/class/net/IRNetFree') && stamp===signature(),'Gateway changed');
    check(!failed && child.exitCode===null && !child.signalCode && ready(child.pid,copy.inbounds),'Listener stopped');
    check(available()>48,'Low memory');
    const next = planFor(copy.inbounds);
    check(next.net.lan===lan,'LAN interface changed');
    const clear = cleanupRules(next.base);
    if (!previous) check(!clear,'Existing TProxy chains');
    if (!clear || previous!==next.text) {
      stage='Firewall refresh';
      const txn = clear + next.text;
      batch(txn,true);
      if (!previous) own('nft');
      batch(txn);
      baseline+=previousCount;
      previousCount=0;
      previous=next.text;
      renewed=process.uptime();
    } else if (process.uptime()-renewed>12) {
      verifyRoute(lan);
      batch(renew);
      renewed=process.uptime();
    }
    const pre = nft('list','chain','inet','irnetfree','irnf_tp_pre');
    previousCount = [...pre.matchAll(/counter packets (\d+) bytes \d+/g)].reduce((sum,m)=>sum+Number(m[1]),0);
    report({ active:true, message:'TProxy active', listeners, addresses:next.routes.length,
      selectedDevices:next.macs?.length ?? null, packets:baseline+previousCount });
    for (let i=0;i<12 && !stopping && child.exitCode===null && !child.signalCode;i++) await sleep(250);
  }
}
async function supervise() {
  process.on('SIGTERM',()=>{stopping=true;});
  process.on('SIGINT',()=>{stopping=true;});
  while (!stopping) {
    let message='Waiting for the gateway';
    try {
      check(!finish().length,'Previous cleanup incomplete');
      report({active:false,message:'Checking gateway'});
      await gateway(false);
    } catch(e) { message = stage+' · '+problem(e); }
    const bad=finish();
    report({active:false,message:bad.length?'Check cleanup: '+bad.join(', '):stopping?'TProxy off':message});
    for(let i=0;i<60 && !stopping;i++) await sleep(250);
  }
}
module.exports={ready,cleanup,planFor,checkPolicy,verifyRoute,problem};
if (require.main===module) {
  process.umask(0o077);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if (process.argv[2]==='check') {
    if (exists(dir+'/child') || exists(dir+'/rule')) {
      console.log(JSON.stringify({message:'Stop TProxy before checking'}));
    } else {
      gateway(true).catch(e=>({message:stage+' · '+problem(e)})).then(result=>{
        if(child?.pid && child.exitCode===null && !child.signalCode) child.kill('SIGKILL');
        const probe=dir+'/probe-'+process.pid+'.json';
        if(exists(probe)) fs.unlinkSync(probe);
        console.log(JSON.stringify(result));
      });
    }
  } else if (process.argv[2]==='cleanup') {
    const bad=finish();
    report({active:false,message:bad.length?'Check cleanup: '+bad.join(', '):'TProxy off'});
    if (bad.length) process.exitCode=1;
  } else supervise().catch(()=>{finish();process.exitCode=1;});
}
