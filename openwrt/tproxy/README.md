# Optional TProxy for OpenWrt LAN users

This experimental add-on uses the running IRNetFree gateway as the authority for routing and sign-in state. The original gateway stays connected. A second instance of its Xray binary accepts new LAN TCP connections on loopback. The build is separate from the default IRNetFree package.

## Requirements

- OpenWrt with opkg, nftables, kmod-nft-tproxy, ip-full, Node.js and IRNetFree 1.49.0 in the default data directory.
- Whole-network TUN and transparent LAN users enabled. Each VPN user needs a generated `lu-tp-N` SOCKS inbound and a source rule set. Balanced profiles, reverse proxies and profiles with observatories are unsupported.
- More than 100 MiB of available memory at startup. The supervisor stops the extra core below 48 MiB and retries when the gateway is ready.

## Build and review

From the repository root, run

```sh
node --test openwrt/tproxy/gateway.test.js
node openwrt/tproxy/build.js
```

Upload the generated `irnetfree-tproxy_*.ipk` in LuCI under **System → Software**. Installation alone leaves redirection off on a fresh install. Under **Services → IRNetFree → TProxy**, run **Check without redirecting** to verify the generated configuration, socket ownership and nft syntax. This briefly starts a local Xray process. **Enable for VPN users** turns on boot startup and starts the supervisor. Watch the matched packet count while making fresh public IPv4 TCP connections. The assigned address count reflects the input rule sets before firewall exclusions. It is not a count of active people.

## Choose who uses TProxy

The standard TUN path is the default on a fresh install. Select **Selected VPN users only**, choose one or more accounts, and click **Save selection** before enabling. **All eligible VPN users** restores the unrestricted scope subject to the same gateway controls. Saving a selection leaves the service switch unchanged. While active, the supervisor picks up changes during its next refresh. Existing connections may need to reconnect.

The add-on stores the mode and stable user IDs in `/etc/irnetfree-tproxy.json`. It reads device assignments and live sign-ins locally. The UI omits passwords and masks voucher codes. A selected user with no eligible device causes no interception for that user. Deleted users and expired sessions cannot broaden the saved selection. The assigned IPv4 counter includes all input routes. The selected device counter counts matching bindings before firewall checks.

## Scope and limitations

- `plan.js` preserves the original inbound tags, routing, DNS, sniffing and outbound configuration. It allocates loopback ports starting at 38951. Ambiguous source assignments stay on the original tunnel. The existing sets enforce IP/MAC binding, sign-in state, blocks and bypasses.
- New public IPv4 TCP connections only. DNS on port 53, UDP, IPv6, local and common private destinations, premarked traffic and DNAT keep their existing paths. IPv4 devices with nft rate rules stay on TUN. LAN traffic shaping with tc operates separately.
- TProxy delivers packets locally, so custom forward-only firewall or accounting rules do not automatically apply. Review custom firewall policy before enabling. The add-on uses the existing LAN user counter maps. Xray metrics from the primary core alone do not describe the second process.
- The supervisor watches the original PID, config file, TUN interface, available memory, user routes and socket ownership. It cannot detect every upstream outage or every hung process. Changes can take several seconds to propagate. A session, profile or firewall change may require reconnecting open TCP sockets.
- The add-on reserves IPv4 rule priority 8986, routing table 10351, mark `0x4e57`, two `irnf_tp_` chains and one timeout set in `inet irnetfree`. A 45-second nft lease limits stale interception if the supervisor stops refreshing it. A parent table reload removes the hooks until the next successful reconciliation. The original service owns the parent table.
- Review your router's custom port forwards, policy routing, firmware version and LAN controls. Use the same server and transport for before/after benchmarks. This add-on makes no throughput guarantee.

## Restore the standard tunnel

Choose **Disable and restore TUN**. This disables boot startup as well. If the panel is unavailable, run these commands over SSH on the router.

```sh
/etc/init.d/irnf-tproxy disable
/etc/init.d/irnf-tproxy stop
```

After the supervisor exits, inspect the state and confirm its objects are gone.

```sh
cat /var/run/irnf-tproxy/state
ip -4 rule show | grep '^8986:'
nft list table inet irnetfree | grep irnf_tp_
```

The two filters should return no matches. To uninstall the optional package, run `opkg remove irnetfree-tproxy`. Do not flush the parent table or delete other policy rules.
