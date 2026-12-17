'use strict';

// Pure planning. A route is never inferred from an account name or a DHCP
// lease. Use the same per-user /32 lists and live firewall sets as sing-box.
const { isIPv4 } = require('node:net');
const firstPort = 38951;
const mark = '0x4e57';
const pref = '8986';
const table = '10351';
const chains = ['irnf_tp_pre', 'irnf_tp_out'];
const tagPattern = /^lu-tp-\d+$/;

function check(ok, msg) {
  if (!ok) throw new Error(msg);
}

function profile(original) {
  check(!original.reverse && !original.observatory && !original.burstObservatory &&
    !original.routing?.balancers?.length, 'Unsupported reverse or balanced profile');
  const users = original.inbounds.filter(i => tagPattern.test(i.tag));
  check(users.length && users.length <= 128 && original.outbounds?.length, 'Requires router users with transparent routing');
  check(new Set(users.map(i => i.tag)).size === users.length, 'Duplicate inbound tag');
  const inbounds = users.map((i, index) => {
    check(i.protocol === 'socks' && i.listen === '127.0.0.1', 'Unexpected user inbound');
    return {
      tag: i.tag, listen: '127.0.0.1', port: firstPort + index,
      protocol: 'dokodemo-door', settings: { network: 'tcp', followRedirect: true },
      streamSettings: { sockopt: { tproxy: 'tproxy' } }, sniffing: i.sniffing
    };
  });
  const result = { ...original, log: { loglevel: 'none' }, inbounds };
  for (const key of ['api', 'stats', 'metrics']) delete result[key];
  return result;
}

// Fail closed on overlapping assignments during a multi-file refresh.
// The unmodified TUN backend handles any address with no eligible rule.
function bindings(inbounds, readSet) {
  const claimed = new Map();
  for (const { tag, port } of inbounds) {
    check(tagPattern.test(tag), 'Invalid route tag');
    const set = readSet(tag);
    check(set.version === 1 && Array.isArray(set.rules), 'Unsupported user route format');
    for (const rule of set.rules) {
      check(Array.isArray(rule.source_ip_cidr) && Object.keys(rule).length === 1, 'Unsupported user selector');
      for (const cidr of rule.source_ip_cidr) {
        if (typeof cidr === 'string' && cidr.includes(':')) continue;
        check(typeof cidr === 'string' && cidr.endsWith('/32') && isIPv4(cidr.slice(0, -3)), 'Expected an IPv4 host route');
        const host = cidr.slice(0, -3);
        if (!claimed.has(host)) claimed.set(host, port);
        else if (claimed.get(host) !== port) claimed.set(host, null);
      }
    }
  }
  return [...claimed].filter(([, p]) => p).sort(([a],[b]) => a.localeCompare(b));
}

function network(base) {
  check(base.includes('chain lu_fwd') && base.includes('set lu_ipmac4') &&
    base.includes('map lu_up') && base.includes('map lu_dn4'), 'Waiting for IRNetFree user controls');
  const lan = base.match(/iifname "([\w.-]{1,15})" ether saddr @bypass_macs/);
  check(lan, 'Unknown IRNetFree LAN interface');
  // nft policing lives on forward. Keep devices subject to policing on that
  // path. tc handles LAN ingress/egress independently of the forward hook.
  const excluded = new Set();
  for (const line of base.split('\n').filter(l => l.includes('limit rate'))) {
    const mac = line.match(/ether saddr ((?:[0-9a-f]{2}:){5}[0-9a-f]{2}) /i);
    if (mac) excluded.add('ether saddr ' + mac[1]);
    else if (line.includes(' ip daddr ')) {
      const ips = line.match(/(?:\d{1,3}\.){3}\d{1,3}/g);
      check(ips?.length && ips.every(isIPv4), 'Unknown download limit');
      for (const ip of ips) excluded.add('ip saddr ' + ip);
    } else check(line.includes(' ip6 daddr '), 'Unknown rate policy');
  }
  return { lan: lan[1], excluded: [...excluded].sort() };
}

function cleanupRules(base) {
  const lines = [];
  for (const c of chains) {
    if (base.includes('chain ' + c + ' {')) lines.push('flush chain inet irnetfree ' + c, 'delete chain inet irnetfree ' + c);
  }
  if (base.includes('set irnf_tp_watch {')) lines.push('delete set inet irnetfree irnf_tp_watch');
  return lines.length ? lines.join('\n') + '\n' : '';
}

const renew = 'flush set inet irnetfree irnf_tp_watch\nadd element inet irnetfree irnf_tp_watch { 6 timeout 45s }\n';

function rules({ lan, excluded }, targets, macs=null) {
  check(/^[\w.-]{1,15}$/.test(lan), 'Invalid interface');
  check(macs===null || (Array.isArray(macs) && macs.every(mac=>/^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/.test(mac))), 'Invalid MAC selection');
  const lines = [
    'table inet irnetfree {',
    ' set irnf_tp_watch { type inet_proto; flags timeout; elements = { 6 timeout 45s }; }',
    ' chain irnf_tp_pre {',
    '  type filter hook prerouting priority -90; policy accept;',
    '  iifname != "' + lan + '" return',
    '  meta nfproto != ipv4 return',
    '  meta l4proto != @irnf_tp_watch return',
    '  ct direction reply return',
    '  ct status dnat return',
    '  meta mark != 0 return',
    '  ether saddr @bypass_macs return',
    '  ether saddr @lu_blocked return',
    '  ip saddr . ether saddr != @lu_ipmac4 return',
    '  ether saddr != @lu_allowed ether saddr != @lu_authorized return',
    ...(macs?.length ? ['  ether saddr != { '+macs.join(', ')+' } return'] : []),
    '  fib daddr type local return',
    '  ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/3 } return',
    '  tcp dport 53 return',
    ...excluded.map(s => '  ' + s + ' return')
  ];
  for (const [ip, port] of (macs?.length===0 ? [] : targets)) {
    check(isIPv4(ip) && Number.isInteger(port) && port >= firstPort && port < firstPort + 128, 'Invalid destination listener');
    const src = '  ip saddr ' + ip;
    lines.push(src + ' ct state new ct mark 0 tcp flags & (syn | ack) == syn ct mark set ' + mark,
      src + ' ct mark ' + mark + ' meta l4proto tcp tproxy ip to 127.0.0.1:' + port + ' meta mark set ' + mark + ' counter');
  }
  lines.push('  meta mark ' + mark + ' counter name ether saddr map @lu_up',
    ' }', ' chain irnf_tp_out {', '  type filter hook output priority -140; policy accept;',
    '  oifname "' + lan + '" ct direction reply ct mark ' + mark + ' counter name ip daddr map @lu_dn4',
    ' }', '}', '');
  return lines.join('\n');
}

function policy(lan) {
  check(/^[\w.-]{1,15}$/.test(lan), 'Invalid interface');
  return {
    route: ['local','0.0.0.0/0','dev','lo','table',table],
    rule: ['pref',pref,'iif',lan,'fwmark',mark,'lookup',table]
  };
}
module.exports = { profile, bindings, network, rules, cleanupRules, renew, policy, mark, pref, table, check };
