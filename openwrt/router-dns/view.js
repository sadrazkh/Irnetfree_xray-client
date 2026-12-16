'use strict';
'require view';
'require rpc';

function api(method, params) {
    return rpc.declare({object:'luci.irnfdns', method:method, params:params || [], expect:{'':{}}});
}
var loadState = api('status');
var actions = {test:api('test'), apply:api('apply',['request']), restore:api('restore',['request'])};
var errors = {
    busy: _('Another DNS change is in progress.'),
    pending: _('Apply or discard pending DHCP edits in LuCI or SSH first.'),
    changed: _('DNS settings changed. Refresh and review the current settings.'),
    invalid: _('Enter one or two distinct DNS server IP addresses.'),
    unsupported: _('This dnsmasq configuration needs manual administration in Network → DHCP and DNS.'),
    failed: _('Cannot verify the router state. Check DHCP and DNS before retrying.'),
    rolledBack: _('Change failed. Previous DNS settings restored.'),
    recovery: _('Automatic recovery could not be verified. Check Network → DHCP and DNS now.')
};
return view.extend({
    load: loadState,
    render: function(initial) {
        var state, busy = false;
        var readOnly = typeof L.hasViewPermission === 'function' && L.hasViewPermission() === false;
        var current = E('p'), summary = E('p', {role:'status'});
        var answers = E('pre', {dir:'ltr',style:'white-space:pre-wrap'});
        var mode = E('select', {'aria-label':_('Router DNS')}, [
            E('option',{value:''},_('Keep current settings')),
            E('option',{value:'auto'},_('Automatic (WAN)')),
            E('option',{value:'cloudflare'},'Cloudflare · 1.1.1.1 + 1.0.0.1'),
            E('option',{value:'google'},'Google · 8.8.8.8 + 8.8.4.4'),
            E('option',{value:'mixed'},'Cloudflare + Google · 1.1.1.1 + 8.8.8.8'),
            E('option',{value:'custom'},_('Custom IP addresses'))
        ]);
        function field(name) {
            return E('input',{type:'text',dir:'ltr',maxlength:45,placeholder:name,'aria-label':name});
        }
        var primary = field(_('First DNS server')), secondary = field(_('Second DNS server (optional)'));
        var custom = E('div',{},[primary,secondary]);
        var test = button(_('Test current DNS'),'test');
        var apply = button(_('Apply and test'),'apply','cbi-button-apply');
        var restore = button(_('Restore previous settings'),'restore','cbi-button-negative');
        function controls() {
            mode.disabled = primary.disabled = secondary.disabled = busy || readOnly || !state.ok;
            custom.hidden = mode.value !== 'custom';
            apply.disabled = mode.disabled || !mode.value || (!custom.hidden && !primary.value.trim());
            restore.disabled = mode.disabled || !state.canRestore;
            test.disabled = busy || readOnly;
        }
        function show(data) {
            state = data;
            var servers = data.servers || [], wan = data.upstream || [];
            var automatic = data.mode === 'auto' || data.mode === 'combined';
            var list = servers.slice();
            if (automatic) list.push('WAN (' + (wan.join(', ') || '—') + ')');
            current.textContent = data.ok ? _('Configured upstreams') + ' · ' + (list.join(' + ') || '—')
                : (errors[data.error] || errors.failed);
            mode.value = data.ok && ['auto','cloudflare','google','mixed','custom'].indexOf(data.mode) >= 0 &&
                servers.length <= 2 ? data.mode : '';
            primary.value = servers[0] || '';
            secondary.value = servers[1] || '';
            controls();
        }
        function button(label, action, style) {
            return E('button',{type:'button','class':'btn '+(style || ''),click:function() {
                if (busy || this.disabled) return;
                var writing = action !== 'test';
                if (writing && !window.confirm(_('Restart dnsmasq for all router DNS clients and check the three listed domains?'))) return;
                busy = true;
                controls();
                summary.textContent = _('Checking router DNS…');
                answers.textContent = '';
                var request = {revision:state.revision,mode:mode.value,
                    servers:[primary.value.trim(),secondary.value.trim()].filter(Boolean)};
                var result = writing ? actions[action](JSON.stringify(request)) : actions.test();
                result.then(function(r) {
                    var message = r.error ? (errors[r.error] || errors.failed) :
                        (r.ok ? _('All DNS checks passed.') : _('DNS checks failed. Missing or non-public IPv4 answer.'));
                    if (r.applied) message = _('DNS settings saved.') + ' ' + message;
                    if (r.recovered === false) message += ' ' + _('Previous DNS also failed the checks.');
                    summary.textContent = message;
                    answers.textContent = (r.answers || []).map(function(a) {
                        return (a.ok ? '✓ ' : '✗ ') + a.name + '   ' + (a.ips.join(', ') || '—');
                    }).join('\n');
                    if (writing && r.error !== 'invalid') return loadState().then(show);
                }).catch(function() {
                    summary.textContent = errors.failed;
                    if (writing) show({ok:false});
                }).finally(function() { busy = false; controls(); });
            }},label);
        }
        mode.addEventListener('change',controls);
        primary.addEventListener('input',controls);
        show(initial);
        return E('div',{},[
            E('h2',{},_('Router DNS')),
            E('p',{},_('Changes affect all devices using dnsmasq, including direct users. The VPN core DNS settings stay separate.')),
            current, mode, custom,
            E('p',{},_('Tests send ordinary DNS queries for example.com, i.instagram.com and x.com. Failed changes roll back. An explicit restore keeps the previous settings even if checks fail.')),
            E('div',{style:'display:flex;gap:12px;flex-wrap:wrap'},[test,apply,restore]),
            summary, answers
        ]);
    },
    handleSaveApply:null,handleSave:null,handleReset:null
});
