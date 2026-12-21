'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { tgz, untgz } = require('../tar');
const { sourceDateEpoch, opkgVersion } = require('../build-ipk');
const { buildLmo, parsePo } = require('../lmo');
const pkg = 'irnetfree-router-dns';
const { version: base } = require('../../package.json');
const revision = '-1', version = base + revision;
const file = name => fs.readFileSync(path.join(__dirname, name), 'utf8').replace(/\r\n/g, '\n');

function build(mtime = sourceDateEpoch()) {
  const archive = entries => tgz(entries, {mtime});
  const data = [
    {name:'usr/lib/irnetfree-router-dns', dir:true},
    ...['router.js','dns.js'].map(name => ({name:'usr/lib/irnetfree-router-dns/' + name, data:file(name)})),
    {name:'usr/libexec/rpcd/luci.irnfdns', data:file('rpc'), mode:0o755},
    {name:'www/luci-static/resources/view/irnetfree/router-dns.js', data:file('view.js')},
    {name:'usr/lib/lua/luci/i18n/irnfdns.fa.lmo', data:buildLmo(parsePo(file('fa.po')))},
    {name:'usr/share/luci/menu.d/luci-app-irnfdns.json', data:JSON.stringify({
      'admin/services/irnetfree/router-dns':{title:'Router DNS', order:60,
        action:{type:'view', path:'irnetfree/router-dns'}, depends:{acl:['luci-app-irnfdns']}}
    })},
    {name:'usr/share/rpcd/acl.d/luci-app-irnfdns.json', data:JSON.stringify({
      'luci-app-irnfdns':{description:'IRNetFree router DNS',
        read:{ubus:{'luci.irnfdns':['status']}},
        write:{ubus:{'luci.irnfdns':['test','apply','restore']}}}
    })}
  ];
  const refresh = '#!/bin/sh\n[ -n "$IPKG_INSTROOT" ] && exit 0\n' +
    'rm -f /tmp/luci-indexcache*\n/etc/init.d/rpcd reload >/dev/null 2>&1\nexit 0\n';
  const control = [
    {name:'control', data:[
      'Package: ' + pkg, 'Version: ' + opkgVersion(base) + revision, 'Depends: irnetfree, node, rpcd, uci, ubus',
      'Architecture: all', 'Section: net', 'Maintainer: IRNetFree contributors',
      'Installed-Size: ' + data.reduce((n, entry) => n + Buffer.byteLength(entry.data || ''), 0),
      'Description: Optional dnsmasq forwarding and DNS checks in IRNetFree LuCI', ''
    ].join('\n')},
    ...['postinst','postrm'].map(name => ({name, data:refresh, mode:0o755}))
  ];
  const out = archive([{name:'debian-binary', data:'2.0\n'},
    {name:'control.tar.gz', data:archive(control)}, {name:'data.tar.gz', data:archive(data)}]);
  if (untgz(untgz(out)[2].data).length !== data.length) throw Error('Invalid package');
  return out;
}
module.exports = { build };
if (require.main === module) {
  const dest = path.resolve(process.argv[2] || 'dist', pkg + '_' + version + '_all.ipk');
  fs.mkdirSync(path.dirname(dest), {recursive:true});
  fs.writeFileSync(dest, build());
  console.log(dest);
}
