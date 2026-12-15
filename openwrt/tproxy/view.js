'use strict';
'require view';
'require rpc';
'require poll';

function api(method) {
    return rpc.declare({object:'luci.irnftproxy',method:method,expect:{'':{}}});
}
var statusCall = api('status');
return view.extend({
    load: function() { return statusCall(); },
    render: function(initial) {
        var busy=false;
        var title=E('h3');
        var result=E('p',{'role':'status'});
        var info=E('pre',{style:'white-space:pre-wrap;line-height:1.9;direction:ltr'});
        function button(label,method,style) {
            return E('button',{'class':'btn '+style,type:'button',click:function() {
                if (busy) return;
                busy=true;
                check.disabled=start.disabled=stop.disabled=true;
                result.textContent=_('Working…');
                api(method)().then(function(r) {
                    if (method==='check') {
                        result.textContent=r.message+(r.listeners?' · '+r.listeners+' '+_('listeners'):'');
                    } else {
                        result.textContent=r.ok?'':_('Service command failed');
                    }
                }).catch(function(e){result.textContent=e.message;})
                  .finally(function(){busy=false;statusCall().then(display);});
            }},label);
        }
        var check=button(_('Check without redirecting'),'check','');
        var start=button(_('Enable for VPN users'),'start','cbi-button-positive');
        var stop=button(_('Disable and restore TUN'),'stop','cbi-button-negative');
        function display(r) {
            var s=r.state||{};
            var stale=s.updated && Math.abs(Date.now()/1000-s.updated)>45;
            var live=s.active && !stale;
            check.disabled=start.disabled=busy||!!r.enabled||!!live;
            stop.disabled=busy||(!r.enabled&&!s.active);
            title.textContent=live?_('TProxy active'):(r.enabled?_('Enabled · waiting for the gateway'):_('TProxy off'));
            info.textContent=[
                (s.active&&stale?_('Status expired'):(s.message||'')),
                _('Start at boot')+' · '+(r.enabled?_('Yes'):_('No')),
                _('User listeners')+' · '+(s.listeners||0),
                _('Assigned IPv4 addresses')+' · '+(s.addresses||0),
                _('Matched packets')+' · '+(s.packets||0),
                _('Available memory')+' · '+(s.free||'-')+' MiB'
            ].join('\n');
        }
        display(initial);
        poll.add(function(){return statusCall().then(display);},3);
        return E('div',{},[
            E('h2',{},'IRNetFree · TProxy'),
            E('p',{},_('Routes new public IPv4 TCP connections for VPN users. Direct devices, DNS, IPv6, UDP and devices with firewall rate limits keep their existing routes.')),
            E('p',{},_('Enabling also starts this service at boot. Disabling restores the regular tunnel. Active TCP sessions may need to reconnect.')),
            title, info, result,
            E('div',{style:'display:flex;gap:12px;flex-wrap:wrap'},[check,start,stop])
        ]);
    },
    handleSaveApply:null,handleSave:null,handleReset:null
});
