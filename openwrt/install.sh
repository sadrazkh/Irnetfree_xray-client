#!/bin/sh
# IRNetFree on OpenWrt — the one-line installer.
#
#   sh -c "$(wget -q -O - https://raw.githubusercontent.com/sadrazkh/Irnetfree_xray-client/main/openwrt/install.sh)"
#   sh install.sh --full   (with City) or sh install.sh --lite (without artwork)
#   sh install.sh /tmp/irnetfree_1.13.1_all.ipk        (a package you already have)
#
# Installs what IRNetFree depends on, the newest release's package (or the one
# given), and prints the link with the router's token. Re-running it upgrades.
# POSIX sh (busybox ash) — this runs on the router.
set -eu
REPO=sadrazkh/Irnetfree_xray-client
IPK="${1:-}"
# Upgrades keep the installed edition. A fresh install defaults to Lite.
installed=lite
if [ -f /usr/lib/irnetfree/assets/windows-city.bin ]; then installed=full; fi
edition="$installed"
case "$IPK" in
	--lite|--full) edition="${IPK#--}"; IPK="" ;;
	*_full.ipk) edition=full ;;
	*_all.ipk) edition=lite ;;
esac
say() { echo; echo "== $*"; }

[ "$(id -u)" = 0 ] || { echo "run this as root"; exit 1; }
[ -f /etc/openwrt_release ] || { echo "this is not OpenWrt"; exit 1; }
. /etc/openwrt_release
say "OpenWrt ${DISTRIB_RELEASE:-?} (${DISTRIB_ARCH:-?})"
# 24.10's feed has node 20, 23.05's has node 18 — both run IRNetFree (the 23.05
# one is exercised in CI too). 22.03 and older have node 16 or none; 25 and
# SNAPSHOT install packages with apk, not opkg, so this script does not fit.
case "${DISTRIB_RELEASE:-}" in
	24.*|23.05*) ;;
	*) echo "IRNetFree needs OpenWrt 23.05 or 24.10 (node 18 / 20 in their feeds); 25 and SNAPSHOT use apk instead of opkg, older releases have no usable node"; exit 1 ;;
esac

say "packages IRNetFree needs"
# The feeds' mirror drops a download now and then — on a router's line even more. opkg install
# skips what is already in place, so a run that failed half-way is simply asked again (three tries).
opkg_retry() {
	n=0
	until opkg install "$@"; do
		n=$((n + 1))
		[ "$n" -lt 3 ] || return 1
		echo "opkg: a download failed — trying again ($n of 2)"
		sleep 3
		opkg update >/dev/null 2>&1 || true
	done
}
opkg update >/dev/null
opkg_retry node kmod-tun nftables ip-full unzip ca-bundle
NODE_MAJOR="$(node -v 2>/dev/null | sed 's/^v//' | cut -d. -f1)"
[ "${NODE_MAJOR:-0}" -ge 18 ] || { echo "node $(node -v 2>/dev/null || echo missing) is too old: IRNetFree needs 18 or newer"; exit 1; }
echo "node $(node -v)"

if [ -z "$IPK" ]; then
	say "the newest release"
	suffix=all
	if [ "$edition" = full ]; then suffix=full; fi
	say "OpenWrt $edition"
	URL="$(wget -q -O - "https://api.github.com/repos/$REPO/releases/latest" | grep -o "https://github.com/$REPO/releases/download/[^\"]*/irnetfree_[^/\"]*_${suffix}\\.ipk" | head -n 1)"
	[ -n "$URL" ] || { echo "could not find the package in the latest release (no internet from the router, or GitHub unreachable) — download the ipk on a PC and run: sh install.sh /tmp/<file>.ipk"; exit 1; }
	IPK=/tmp/irnetfree.ipk
	echo "$URL"
	wget -q -O "$IPK" "$URL"
fi

say "install"
# The two editions have the same opkg name and version. An explicit edition
# switch must also work within one release. Keep opkg's downgrade protection.
if [ "$edition" != "$installed" ] && [ -f /usr/lib/irnetfree/package.json ]; then
	opkg --force-reinstall install "$IPK"
else
	opkg install "$IPK"
fi

say "service"
i=0
until [ -s /etc/irnetfree/token ]; do
	i=$((i+1))
	[ $i -lt 30 ] || break
	sleep 1
done
LAN="$(uci -q get network.lan.ipaddr || echo 192.168.1.1)"
PORT="$(uci -q get irnetfree.main.port || echo 6969)"
echo
echo "IRNetFree is installed and running. Open it here:"
echo "  http://$LAN:$PORT/?token=$(cat /etc/irnetfree/token 2>/dev/null)"
echo "or LuCI -> Services -> IRNetFree. The token lives in /etc/irnetfree/token"
echo "(cat it any time); it is never written to the system log."
# The cores: the app's own download first. The LAN's DNS (REFUSED for the
# HTTPS/SVCB queries phones and browsers send, expectedIPs) is verified on
# xray 26.3.27 and newer; the feeds' xray-core is older (23.05: 24.12.31,
# 24.10: 25.1.30) and ships no geoip.dat/geosite.dat. Required files is in
# the :6969 web UI only; LuCI's own Settings tab has no core download.
echo "Cores: in the web UI (the link above): Settings -> Required files first -- not LuCI's Settings tab."
echo "       It fetches the ARM/MIPS build of xray and sing-box, with the geo files: the LAN's DNS is"
echo "       verified on xray 26.3.27 and newer, and the feed's xray-core is older. A new core is used"
echo "       from the next connect (Disconnect, then Connect)."
echo "       Fallback only, when the router cannot reach GitHub: opkg install xray-core sing-box"
echo "Log:   logread -e irnetfree"
# The browser: up to v1.16.0 every file in the package was dated 1970 and the
# LuCI views keep their URLs from version to version, so a browser holds the
# old views as "fresh" for years and never asks the router again; Ctrl+F5 only
# refreshes what one page load fetches, not the views LuCI loads after it.
echo "After an upgrade (always, coming from v1.16.0 or older): log out of LuCI, clear this"
echo "       browser's cached images and files (Ctrl+Shift+Del; on a phone: the browser's"
echo "       Delete browsing data -> cached images and files), then log in again. Otherwise the"
echo "       browser keeps showing the old LuCI pages; a private window shows the new ones at once."
