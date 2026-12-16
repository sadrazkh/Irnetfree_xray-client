# Router DNS for OpenWrt

This optional LuCI package manages the default DNS forwarders for clients of the router's dnsmasq. It works independently of TProxy and the VPN switch. It leaves the IRNetFree core DNS settings, DHCP advertisements, firewall rules and rebind protection unchanged. The selected providers use ordinary DNS. A device using its own resolver may see different results.

## Build and use

Build in the repository root with Node.js. Install the resulting IPK from LuCI under **System → Software** on an opkg router with IRNetFree, rpcd, UCI, ubus and a standard dnsmasq instance.

```sh
node --require ./tests/noNetwork.preload.js --test tests/openwrtAddons.test.js
node openwrt/router-dns/build.js dist
```

Open **Services → IRNetFree → Router DNS**. Sign in again if the new permissions are not visible. Installation and page load leave DNS untouched. The page shows configured upstream addresses, including WAN resolvers from the standard auto file when used. It cannot identify which server answered a specific query.

- **Test current DNS** sends three A queries through 127.0.0.1 for example.com, i.instagram.com and x.com. Missing, private and common reserved addresses fail the check. This cannot authenticate a public answer or test an app.
- **Apply and test** replaces default forwarders with Cloudflare, Google, a mixed pair or one or two IP addresses. **Automatic** clears the defaults and resumes WAN resolution. Conditional server entries remain in place. A change restarts dnsmasq for the entire network, which can briefly interrupt DNS and DHCP. The public probes are retried once on failure.
- **Restore previous settings** undoes the last successful change if the current options still match it. Manual restore deliberately keeps the old settings even if those probes fail. This allows returning to an ISP or a network that deliberately blocks the test domains.

## Recovery and review

The plugin commits only its changes to `server` and `noresolv` in the DHCP UCI package. It uses a private delta directory, checks for pending edits in standard CLI and rpcd locations, and saves the previous pair in a root-only file at `/etc/irnetfree-router-dns.json`. Do not edit DHCP settings concurrently. Multiple instances, nonstandard ports, custom resolv files and special global forwarders require manual administration. Use a DNS server reachable from the router. Do not enter the router's own LAN address.

Automatic rollback runs in the request process. A power loss, process kill or concurrent edit can prevent recovery. After an interrupted operation open LuCI by LAN IP and inspect **Network → DHCP and DNS**. Compare **DNS Forwards** and **Ignore resolv file** with the saved pair, then save and apply if necessary. A leftover lock under `/var/run/irnf-dns.lock` clears on reboot. Removing the package keeps the active DNS settings and backup. Restore first if desired.

Before release, exercise apply, negative probes, manual restore, pending edits and reboot on a disposable OpenWrt image. Verify local names, split DNS, clients on direct and VPN policies, and DNS behavior while the kill switch is active.
