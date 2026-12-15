'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const { buildNftRuleset } = require('../../src/main/openwrtNet');
const { ruleSetText } = require('../../src/modules/lanUsers/router/plan');
const { untgz } = require('../tar');
const { build } = require('./build');
const plan = require('./plan');
const {profile,bindings,network,rules,cleanupRules,renew,policy} = plan;
const mac = '02:00:00:00:00:01';
const host = '192.0.2.10';
const user = n=>({tag:'lu-tp-'+n,listen:'127.0.0.1',protocol:'socks',port:22000+n,sniffing:{enabled:true}});
const original = {metrics:{},api:{},inbounds:[{tag:'socks-in'},user(1),user(2)],outbounds:[{tag:'vpn1'},{tag:'vpn2'}],
  routing:{rules:[{inboundTag:['lu-tp-2'],outboundTag:'vpn2'}]}};
const {inbounds}=profile(original);
const base=buildNftRuleset({lanIf:'br-test',lanUsers:{allowed:[mac],unassigned:'login',rates:[]}});
const set=ips=>JSON.parse(ruleSetText(ips));
const targets=bindings(inbounds,tag=>set([tag==='lu-tp-1'?host+'/32':'192.0.2.11/32']));

test('one distinct loopback listener per transparent user and identical routing',()=>{
  const next=profile(original);
  assert.deepEqual(next.routing,original.routing);
  assert.deepEqual(next.outbounds,original.outbounds);
  assert(!next.metrics && !next.api && original.metrics);
  assert.deepEqual(inbounds.map(i=>i.tag),['lu-tp-1','lu-tp-2']);
  for (const i of inbounds) {
    assert.equal(i.listen,'127.0.0.1');
    assert.equal(i.settings.network,'tcp');
    assert.equal(i.settings.followRedirect,true);
    assert.equal(i.streamSettings.sockopt.tproxy,'tproxy');
  }
  assert.throws(()=>profile({...original,observatory:{}}));
  assert.throws(()=>profile({...original,inbounds:[]}));
  assert.throws(()=>profile({...original,inbounds:[user(1),user(1)]}));
});
test('bindings reject invalid routes and omit ambiguous addresses and IPv6',()=>{
  assert.deepEqual(targets,[[host,38951],['192.0.2.11',38952]]);
  assert.deepEqual(bindings(inbounds,()=>set([host+'/32','2001:db8::1/128'])),[]);
  assert.throws(()=>bindings(inbounds,()=>set([host+'/24'])));
  assert.throws(()=>bindings(inbounds,()=>set(['bad/32'])));
  assert.throws(()=>bindings(inbounds,()=>({version:1,rules:[{}]})));
});
test('native user sets, counters and bypass gates precede TProxy',()=>{
  const s=rules(network(base),targets);
  for(const k of ['lu_blocked','lu_allowed','lu_authorized','lu_ipmac4','bypass_macs'])
    assert(s.indexOf('@'+k)>0 && s.indexOf('@'+k)<s.indexOf(' tproxy ip'));
  for(const q of ['br-test','ct state new','ct direction reply return','ct status dnat return',
    'meta mark != 0','fib daddr type local','tcp dport 53 return','map @lu_up','map @lu_dn4',
    'meta l4proto != @irnf_tp_watch return','timeout 45s','127.0.0.1:38952']) assert(s.includes(q));
  assert(!rules(network(base),[]).includes(' tproxy ip'));
  assert(renew.includes('timeout 45s'));
  assert.throws(()=>network('table inet irnetfree {}'));
});
test('keep upload and download policing on original path',()=>{
  const limited=buildNftRuleset({lanIf:'br-test',lanUsers:{rates:[{mac,ips:[host],up:128,down:512}]}});
  const t=rules(network(limited),targets);
  assert(t.includes('ether saddr '+mac+' return'));
  assert(t.includes('ip saddr '+host+' return'));
  assert.throws(()=>network(base+'\nunknown limit rate over 100'));
});
test('cleanup only removes the two owned chains and watchdog',()=>{
  const text=cleanupRules(base+rules(network(base),targets));
  assert.equal(text.trim().split('\n').length,5);
  assert(!/flush table|delete table|lu_allowed|lu_fwd|bypass_macs/.test(text));
  assert.equal(cleanupRules(base),'');
  assert.deepEqual(policy('br-test').rule,['pref','8986','iif','br-test','fwmark','0x4e57','lookup','10351']);
  assert.throws(()=>policy('invalid name'));
});
test('package is deterministic with write-scoped controls',()=>{
  const bytes=build();
  assert(bytes.equals(build()));
  const files=untgz(untgz(bytes)[2].data);
  const get=name=>files.find(e=>e.name.endsWith(name));
  const acl=JSON.parse(get('acl.d/luci-app-irnftproxy.json').data)['luci-app-irnftproxy'];
  assert.deepEqual(acl.read.ubus['luci.irnftproxy'],['status']);
  assert.deepEqual(acl.write.ubus['luci.irnftproxy'],['start','stop','check']);
  assert.equal(get('init.d/irnf-tproxy').mode,0o755);
  assert.equal(get('rpcd/luci.irnftproxy').mode,0o755);
  new Function(get('tproxy-users.js').data.toString());
});
test('partial setup and cleanup failures retain only failed ownership records',()=>{
  const calls=[], files=new Map(['nft','rule','route'].map(k=>['/var/run/irnf-tproxy/'+k,'br-test']));
  const fake={existsSync:k=>files.has(k),readFileSync:k=>files.get(k),unlinkSync:k=>files.delete(k)};
  const execFileSync=(bin,args,o)=>{
    const line=bin+' '+args.join(' ');
    calls.push(o.input||line);
    if(line==='nft list tables')return 'table inet irnetfree';
    if(line==='nft list table inet irnetfree')return base+rules(network(base),targets);
    if(line==='ip -4 rule show')return '8986: from all fwmark 0x4e57 iif br-test lookup 10351';
    if(line==='ip -4 route show table all')return 'local default dev lo table 10351 scope host';
    if(line.startsWith('ip -4 rule del'))throw Error('test failure');
    return '';
  };
  const mod={exports:{}};
  vm.runInNewContext(fs.readFileSync(__dirname+'/gateway.js','utf8'),{
    module:mod,process:{env:{}},require:k=>k==='node:fs'?fake:k==='./plan'?plan:{execFileSync}
  });
  assert.equal(mod.exports.cleanup().join(','),'rule');
  assert.deepEqual([...files.keys()],['/var/run/irnf-tproxy/rule']);
  assert(calls.some(s=>s.includes('route del local 0.0.0.0/0 dev lo table 10351')));
  assert(!calls.some(s=>s.includes('delete table')));
});
