'use strict';
'require view';
'require rpc';
'require poll';

function api(method) {
    return rpc.declare({object:'luci.irnftproxy',method:method,expect:{'':{}}});
}
var statusCall = api('status');
var optionsCall = api('options');
var saveScope = rpc.declare({
    object:'luci.irnftproxy', method:'save', params:['selection'], expect:{'':{}}
});
return view.extend({
    load: function() {
        return Promise.all([statusCall(), optionsCall().catch(function(){return {ok:false};})]);
    },
    render: function(initial) {
        var busy=false;
        var title=E('h3');
        var result=E('p',{'role':'status'});
        var info=E('pre',{style:'white-space:pre-wrap;line-height:1.9;direction:ltr'});
        var options=initial[1], dirty=false;
        var mode=E('select',{'aria-label':_('VPN users')},[
            E('option',{value:'all'},_('All eligible VPN users')),
            E('option',{value:'selected'},_('Selected VPN users only'))
        ]);
        mode.value=options.mode || 'all';
        var inputs=[], list=E('div',{style:'margin:12px 0'});
        var apply=E('button',{type:'button','class':'btn cbi-button-apply'},_('Save selection'));
        function changed(evt) {
            if(evt) dirty=true;
            list.hidden=mode.value!=='selected';
            var any=inputs.some(function(i){return i.checked;});
            apply.disabled=busy||!dirty||(!list.hidden&&!any);
            if(evt) result.textContent=apply.disabled?_('Choose at least one user'):_('Save to update the user list');
            if(dirty) start.disabled=check.disabled=true;
        }
        (options.users||[]).forEach(function(u) {
            var box=E('input',{type:'checkbox',value:u.id});
            box.checked=(options.ids||[]).indexOf(u.id)!==-1;
            inputs.push(box);
            box.addEventListener('change',changed);
            list.appendChild(E('label',{style:'display:block;margin:6px 0'},[box,document.createTextNode(' '+u.label)]));
        });
        if(!inputs.length) list.appendChild(E('p',{},_('No eligible VPN users')));
        mode.addEventListener('change',changed);
        apply.addEventListener('click',function(){
            if (busy || apply.disabled) return;
            var ids=inputs.filter(function(i){return i.checked;}).map(function(i){return i.value;});
            busy=true;
            mode.disabled=apply.disabled=start.disabled=check.disabled=true;
            inputs.forEach(function(i){i.disabled=true;});
            saveScope(JSON.stringify({mode:mode.value,ids:ids})).then(function(r){
                if (!r.ok) throw new Error(_('Could not save. Refresh the user list.'));
                dirty=false;
                result.textContent=_('Selection saved. The service switch is unchanged.');
            }).catch(function(e){result.textContent=e.message;}).finally(function(){
                busy=false;
                mode.disabled=false;
                inputs.forEach(function(i){i.disabled=false;});
                changed();
                statusCall().then(display);
            });
        });
        var picker=options.ok ? E('fieldset',{},[
            E('legend',{},_('Who should use TProxy?')), mode,list,apply,
            E('p',{},_('Other VPN users stay on TUN. Changes to a running service may interrupt existing connections.'))
        ]) : E('p',{},_('User selection requires write access and a readable IRNetFree profile.'));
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
            check.disabled=start.disabled=busy||dirty||!options.ok||!!r.enabled||!!live;
            stop.disabled=busy||(!r.enabled&&!s.active);
            title.textContent=live?_('TProxy active'):(r.enabled?_('Enabled · waiting for the gateway'):_('TProxy off'));
            info.textContent=[
                (s.active&&stale?_('Status expired'):(s.message||'')),
                _('Start at boot')+' · '+(r.enabled?_('Yes'):_('No')),
                _('User listeners')+' · '+(s.listeners||0),
                _('Assigned IPv4 addresses')+' · '+(s.addresses||0),
                _('Selected devices')+' · '+(s.selectedDevices==null?'—':s.selectedDevices),
                _('Matched packets')+' · '+(s.packets||0),
                _('Available memory')+' · '+(s.free||'-')+' MiB'
            ].join('\n');
        }
        changed();
        display(initial[0]);
        poll.add(function(){return statusCall().then(display);},3);
        return E('div',{},[
            E('h2',{},'IRNetFree · TProxy'),
            E('p',{},_('Routes new public IPv4 TCP connections for VPN users. Direct devices, DNS, IPv6, UDP and devices with firewall rate limits keep their existing routes.')),
            E('p',{},_('Enabling also starts this service at boot. Disabling restores the regular tunnel. Active TCP sessions may need to reconnect.')),
            title, info, picker, result,
            E('div',{style:'display:flex;gap:12px;flex-wrap:wrap'},[check,start,stop])
        ]);
    },
    handleSaveApply:null,handleSave:null,handleReset:null
});
