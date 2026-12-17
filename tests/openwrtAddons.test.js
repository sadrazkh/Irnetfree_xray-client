'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { snapshot, plan, status, probe, change, revision } = require('../openwrt/router-dns/dns');
const { write } = require('../openwrt/router-dns/router');
const { build } = require('../openwrt/router-dns/build');
const { untgz } = require('../openwrt/tar');
const { parsePo } = require('../openwrt/lmo');
// Also exercise the standalone TProxy tests under npm test / CI.
require('../openwrt/tproxy/gateway.test');

test('both optional packages sort below a final release and retain their opkg revision', () => {
  const base = require('../package.json').version.replace('-', '~');
  for (const [factory, pkg, rev] of [[build, 'irnetfree-router-dns', 1],
    [require('../openwrt/tproxy/build').build, 'irnetfree-tproxy', 8]]) {
    const raw = untgz(factory(1720000000))[1].data;
    const ctl = untgz(raw).find(e => e.name.endsWith('/control')).data.toString().split('\n');
    assert.ok(ctl.includes('Package: ' + pkg));
    assert.ok(ctl.includes('Version: ' + base + '-' + rev));
    assert.ok(ctl.includes('Architecture: all'));
  }
});

const state = options => snapshot({cfg:{'.type':'dnsmasq', ...options}});
const initial = state({server:['/corp.test/192.168.9.1'], rebind_protection:'1'});
const mixed = plan(initial, {mode:'mixed'});
const params = {revision:revision(initial), mode:'mixed'};
function fixture() {
  const io = {
    current:initial, saved:null, starts:0, writes:0,
    read:() => io.current, backup:() => io.saved,
    save: data => { io.saved = data; },
    write: (from, to) => { assert.deepEqual(io.current, from); io.current = to; io.writes++; },
    restart: () => { io.starts++; },
    probe: async () => ({ok:true})
  };
  return io;
}

test('router DNS presets preserve split DNS and leave unrelated options alone', () => {
  assert.deepEqual(mixed, {server:['/corp.test/192.168.9.1','1.1.1.1','8.8.8.8'], noresolv:'1'});
  assert.deepEqual(plan(mixed, {mode:'auto'}), initial);
  for (const mode of ['auto','cloudflare','google','mixed']) {
    assert.equal(status(plan(initial, {mode}), null, []).mode, mode);
  }
  assert.equal(status(state({server:['1.1.1.1']}), null, ['192.168.1.1']).mode, 'combined');
  assert.deepEqual(plan(initial, {mode:'custom',servers:['2001:4860:4860::8888']}).server,
    ['/corp.test/192.168.9.1','2001:4860:4860::8888']);
});
test('refuse ambiguous configurations, unsupported forwarders, invalid modes and injected servers', () => {
  assert.throws(() => snapshot({a:{'.type':'dnsmasq'}, b:{'.type':'dnsmasq'}}));
  for (const option of [{server:['127.0.0.1#5453']}, {server:'1.1.1.1'}, {port:'0'},
    {resolvfile:'/tmp/custom'}, {disabled:'1'}]) assert.throws(() => state(option));
  for (const servers of [[], ['1.1.1.1;echo'], ['1.1.1.1','1.1.1.1'], ['::1'], ['127.0.0.1'],
    ['0.0.0.0'], ['0:0:0:0:0:0:0:1'], ['ff02::1'], ['224.1.1.1'], ['/local/8.8.8.8'], ['1.1.1.1','2.2.2.2','3.3.3.3']]) {
    assert.throws(() => plan(initial,{mode:'custom',servers}), /invalid/);
  }
  assert.throws(() => plan(initial,{mode:'__proto__'}));
});
test('local probe rejects empty, mixed private/public, reserved and timed-out answers', async () => {
  for (const value of [[], ['1.2.3.4','10.10.34.35'], ['192.0.2.1'], ['100.64.1.1'], null]) {
    const report = await probe(async name => {
      if (name !== 'x.com') return ['1.2.3.4'];
      if (!value) throw Error('timeout');
      return value;
    });
    assert.equal(report.ok, false);
    assert.deepEqual(report.answers.map(a => a.ok), [true,true,false]);
  }
});
test('one-level undo persists across requests and restores the original unset option', async () => {
  const io = fixture();
  assert.ok((await change(io, 'apply', params)).applied);
  assert.deepEqual(io.current, mixed);
  assert.equal(status(io.current,io.saved,[]).canRestore, true);
  assert.ok((await change(io, 'apply', {...params,revision:revision(mixed)})).unchanged);
  assert.equal(io.writes, 1);
  io.probe = async () => ({ok:false});
  const result = await change(io, 'restore', {revision:revision(mixed)});
  assert.equal(result.applied, true);
  assert.equal(result.ok, false);
  assert.deepEqual(io.current, initial);
  assert.equal(status(io.current,io.saved,[]).canRestore, false);
});
test('failed DNS health checks revert both options and keep the previous undo point', async () => {
  const io = fixture();
  const saved = io.saved = {before:mixed,after:initial};
  io.probe = async () => ({ok:io.starts === 2});
  const result = await change(io, 'apply', params);
  assert.equal(result.error, 'rolledBack');
  assert.equal(result.recovered, true);
  assert.equal(io.starts, 2);
  assert.deepEqual(io.current, initial);
  assert.deepEqual(io.saved, saved);
});
test('restart failure rolls back, unsuccessful recovery is reported', async () => {
  const io = fixture();
  io.restart = () => { if (!io.starts++) throw Error('restart'); };
  assert.equal((await change(io, 'apply', params)).error, 'rolledBack');
  assert.deepEqual(io.current, initial);
  io.restart = () => { throw Error('restart'); };
  assert.equal((await change(io, 'apply', params)).error, 'recovery');
});
test('no stale writes or undo across a conflicting admin edit', async () => {
  const io = fixture();
  await assert.rejects(change(io, 'apply', {...params,revision:'old'}), /changed/);
  await assert.rejects(change(io, 'restore', params), /changed/);
  assert.equal(io.writes, 0);
  const external = state({server:['8.8.4.4']});
  io.restart = () => { io.current = external; };
  assert.equal((await change(io, 'apply', params)).error, 'recovery');
  assert.equal(io.current, external);
  assert.equal(io.writes, 1);
});
test('a concurrent edit to the target value is not ours to undo', async () => {
  const io = fixture();
  io.write = () => { io.current = mixed; throw Error('changedBeforeCommit'); };
  assert.equal((await change(io, 'apply', params)).error, 'changed');
  assert.equal(io.current, mixed);
  assert.equal(io.starts, 0);
  assert.equal(io.saved, null);
});
test('UCI edits use a private delta directory and guard against pending edits before commit', () => {
  const calls = [];
  const exec = (bin,args) => { assert.equal(bin,'/sbin/uci'); calls.push(args); };
  write(initial, mixed, exec, () => initial, () => {});
  assert.deepEqual(calls.map(a => a.slice(2)), [
    ['delete','dhcp.@dnsmasq[0].server'],
    ['add_list','dhcp.@dnsmasq[0].server=/corp.test/192.168.9.1'],
    ['add_list','dhcp.@dnsmasq[0].server=1.1.1.1'],
    ['add_list','dhcp.@dnsmasq[0].server=8.8.8.8'],
    ['set','dhcp.@dnsmasq[0].noresolv=1'], ['commit','dhcp']
  ]);
  assert.ok(calls.every(a => a[0] === '-t' && a[1] === calls[0][1]));
  assert.equal(fs.existsSync(calls[0][1]), false);
  calls.length = 0;
  let checks = 0;
  assert.throws(() => write(mixed, initial, exec, () => mixed, () => {
    if (++checks === 2) throw Error('pending');
  }), /pending/);
  assert.ok(calls.some(a => a[2] === 'delete' && a[3].endsWith('noresolv')));
  assert.ok(!calls.some(a => a[2] === 'commit'));
  assert.equal(fs.existsSync(calls[0][1]), false);
});
test('DNS package is inert on install, scoped, translated and reproducible', () => {
  const bytes = build(1720000000);
  assert.ok(bytes.equals(build(1720000000)));
  const [,control,data] = untgz(bytes);
  for (const entry of untgz(control.data)) assert.doesNotMatch(entry.data.toString(),/dnsmasq restart|uci (set|commit)/);
  const files = untgz(data.data);
  const find = suffix => files.find(f => f.name.endsWith(suffix));
  const acl = JSON.parse(find('acl.d/luci-app-irnfdns.json').data)['luci-app-irnfdns'];
  assert.deepEqual(acl.read, {ubus:{'luci.irnfdns':['status']}});
  assert.deepEqual(acl.write, {ubus:{'luci.irnfdns':['test','apply','restore']}});
  assert.equal(find('rpcd/luci.irnfdns').mode, 0o755);
  assert.ok(find('irnfdns.fa.lmo'));
  const source = find('router-dns.js').data.toString();
  const fa = new Map(parsePo(fs.readFileSync(require.resolve('../openwrt/router-dns/fa.po'),'utf8')));
  for (const [,key] of source.matchAll(/_\('([^']+)'\)/g)) assert.ok(fa.get(key),key);
  new Function(source);
});

test('LuCI loads without changes, requires confirmation, and disables read-only edits', async () => {
  const source = fs.readFileSync(require.resolve('../openwrt/router-dns/view.js'),'utf8');
  const calls = [];
  let allowed = false, writable = true;
  const rpc = { declare: ({method}) => async request => {
    calls.push([method,request]);
    return method === 'status' ? status(initial,null,[]) : {ok:true,applied:true};
  }};
  const E = (tag,attrs,children) => ({tag,...attrs,children,addEventListener() {}});
  const page = new Function('view','rpc','E','_','L','window',source)(
    {extend:v => v},rpc,E,s => s,{hasViewPermission:() => writable},{confirm:() => allowed});
  const data = await page.load();
  const root = page.render(data);
  const mode = root.children.find(e => e.tag === 'select');
  const buttons = tree => tree.children.find(e => e.children?.[0]?.tag === 'button').children;
  const [,apply,restore] = buttons(root);
  assert.equal(restore.disabled,true);
  mode.value = 'google';
  apply.click();
  assert.deepEqual(calls.map(c => c[0]),['status']);
  allowed = true;
  apply.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(c => c[0]),['status','apply','status']);
  assert.equal(JSON.parse(calls[1][1]).mode,'google');
  writable = false;
  assert.ok(buttons(page.render(data)).every(b => b.disabled));
});
