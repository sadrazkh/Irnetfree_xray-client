'use strict';
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const { snapshot, status, probe, change, plain, same } = require('./dns');

const backupPath = '/etc/irnetfree-router-dns.json';
const lock = '/var/run/irnf-dns.lock';
const config = 'dhcp.@dnsmasq[0].';
const read = file => fs.readFileSync(file, 'utf8');
const run = (bin, args, timeout = 1500) => execFileSync(bin, args, {
  encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe']
});
function readState() {
  const result = run('/bin/ubus', ['call', 'uci', 'get', JSON.stringify({config:'dhcp', type:'dnsmasq'})]);
  return snapshot(JSON.parse(result).values);
}
function upstream() {
  try {
    return read('/tmp/resolv.conf.d/resolv.conf.auto').split('\n')
      .map(line => line.match(/^\s*nameserver\s+(\S+)/)?.[1]).filter(plain);
  } catch { return []; }
}
function backup() {
  if (!fs.existsSync(backupPath)) return null;
  const data = JSON.parse(read(backupPath));
  const checked = value => snapshot({dns: {...value, '.type':'dnsmasq'}});
  return { before: checked(data.before), after: checked(data.after) };
}
function save(data) {
  if (!data) return fs.rmSync(backupPath, {force:true});
  const tmp = backupPath + '.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data) + '\n', {mode:0o600, flag:'wx'});
  fs.renameSync(tmp, backupPath);
}
function guard() {
  if (run('/sbin/uci', ['changes','dhcp']).trim()) throw new Error('pending');
  for (const root of ['/var/run/rpcd', '/tmp/run/rpcd', '/tmp']) {
    if (!fs.existsSync(root)) continue;
    for (const name of fs.readdirSync(root)) {
      if (!/^(uci-[\w-]+|snapshot-(files|delta))$/.test(name)) continue;
      const file = root + '/' + name + '/dhcp';
      if (fs.statSync(file, {throwIfNoEntry:false})?.size) throw new Error('pending');
    }
  }
}

// Private UCI delta directory. No shell expansion, global revert or commit
// of a pending CLI change. Only the two forwarding options can be changed.
function write(before, after, exec = run, verify = readState, check = guard) {
  check();
  const dir = fs.mkdtempSync(join(tmpdir(), 'irnf-dns-'));
  const uci = (...args) => exec('/sbin/uci', ['-t', dir, ...args]);
  try {
    if (!same(before.server, after.server)) {
      if (before.server.length) uci('delete', config + 'server');
      for (const ip of after.server) uci('add_list', config + 'server=' + ip);
    }
    if (before.noresolv !== after.noresolv) {
      if (after.noresolv === null) uci('delete', config + 'noresolv');
      else uci('set', config + 'noresolv=' + after.noresolv);
    }
    check();
    if (!same(before, verify())) throw new Error('changedBeforeCommit');
    uci('commit', 'dhcp');
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
}
const router = {
  read: readState, backup, save, write, probe,
  restart: () => run('/etc/init.d/dnsmasq', ['restart'], 4500)
};
async function request(action) {
  if (action === 'status') return status(readState(), backup(), upstream());
  if (action === 'test') return probe();
  if (!['apply','restore'].includes(action)) throw new Error('invalid');
  const input = JSON.parse(read(0));
  if (typeof input.request !== 'string' || input.request.length > 512) throw new Error('invalid');
  const params = JSON.parse(input.request);
  try { fs.mkdirSync(lock, {mode:0o700}); } catch { throw new Error('busy'); }
  try {
    guard();
    return await change(router, action, params);
  } finally { fs.rmdirSync(lock); }
}
if (require.main === module) {
  process.umask(0o077);
  request(process.argv[2]).catch(e => ({
    ok:false, error:['busy','pending','changed','invalid','unsupported'].includes(e.message) ? e.message : 'failed'
  })).then(result => console.log(JSON.stringify(result)));
}
module.exports = { write };
