'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { tgz, untgz } = require('../tar');
const { sourceDateEpoch, opkgVersion } = require('../build-ipk');
const { version: base } = require('../../package.json');
const pkg = 'irnetfree-tproxy', revision = '-8', version = base + revision;
const file = name => fs.readFileSync(path.join(__dirname,name),'utf8').replace(/\r\n/g,'\n').trimEnd()+'\n';

function build(mtime = sourceDateEpoch()) {
  const archive = entries => tgz(entries, {mtime});
  const contents = [
    {name:'usr/lib/irnetfree-tproxy',dir:true},
    ...['gateway.js','plan.js','scope.js'].map(name=>({name:'usr/lib/irnetfree-tproxy/'+name,data:file(name)})),
    {name:'etc/init.d/irnf-tproxy',data:file('init'),mode:0o755},
    {name:'usr/libexec/rpcd/luci.irnftproxy',data:file('rpc'),mode:0o755},
    {name:'www/luci-static/resources/view/irnetfree/tproxy-users.js',data:file('view.js')},
    {name:'usr/share/luci/menu.d/luci-app-irnftproxy.json',data:JSON.stringify({
      'admin/services/irnetfree/tproxy':{title:'TProxy',order:50,action:{type:'view',path:'irnetfree/tproxy-users'},depends:{acl:['luci-app-irnftproxy']}}
    })},
    {name:'usr/share/rpcd/acl.d/luci-app-irnftproxy.json',data:JSON.stringify({
      'luci-app-irnftproxy':{description:'IRNetFree TProxy',read:{ubus:{'luci.irnftproxy':['status']}},write:{ubus:{'luci.irnftproxy':['start','stop','check','options','save']}}}
    })}
  ];
  const head='#!/bin/sh\n[ -n "$IPKG_INSTROOT" ] && exit 0\n';
  const reload='rm -f /tmp/luci-indexcache*\n/etc/init.d/rpcd reload >/dev/null 2>&1\nexit 0\n';
  const scripts = [
    {name:'control',data:['Package: '+pkg,'Version: '+opkgVersion(base)+revision,'Depends: irnetfree, kmod-nft-tproxy, ip-full, nftables, node',
      'Architecture: all','Section: net','Maintainer: IRNetFree contributors',
      'Installed-Size: '+contents.reduce((s,x)=>s+Buffer.byteLength(x.data||''),0),
      'Description: Optional transparent TCP routing for IRNetFree LAN users',''].join('\n')},
    {name:'postinst',mode:0o755,data:head+'/etc/init.d/irnf-tproxy enabled && /etc/init.d/irnf-tproxy start\n'+reload},
    {name:'postrm',mode:0o755,data:head+reload},
    {name:'prerm',mode:0o755,data:head+
      '[ "$PKG_UPGRADE" = 1 ] || /etc/init.d/irnf-tproxy disable\n'+
      '/etc/init.d/irnf-tproxy stop >/dev/null 2>&1\n'+
      'i=0\nwhile [ -f /var/run/irnf-tproxy/child ] && [ "$i" -lt 25 ]; do sleep 1; i=$((i+1)); done\n'+
      '/usr/bin/node /usr/lib/irnetfree-tproxy/gateway.js cleanup\n'}
  ];
  const out=archive([{name:'debian-binary',data:'2.0\n'},{name:'control.tar.gz',data:archive(scripts)},{name:'data.tar.gz',data:archive(contents)}]);
  if(untgz(untgz(out)[2].data).length!==contents.length) throw Error('Package structure');
  return out;
}
module.exports={build};
if(require.main===module) {
  const dest=path.resolve(process.argv[2]||'.',pkg+'_'+version+'_all.ipk');
  const bytes=build();
  fs.mkdirSync(path.dirname(dest), {recursive:true});
  fs.writeFileSync(dest,bytes);
  console.log(dest,require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
}
