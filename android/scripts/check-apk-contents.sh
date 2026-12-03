#!/usr/bin/env bash
# Reads a built APK and says whether every native piece the tunnel needs is in it.
#
#   check-apk-contents.sh <apk> <libv2ray.aar> [tag]
#
# With "tag" as the third argument a missing piece fails (exit 1): nothing is
# published. Without it (a manual run, a branch build) it is a warning.
#
# Why (KI-020): fetch-libs.sh treats a failed download as a warning, and the
# release workflow builds hev-socks5-tunnel with continue-on-error, because a
# fork without network access must still build. So a tag could ship an APK
# whose tunnel cannot start (no hev, no Xray core), with no geo rules, or
# without the sing-box / Xray-PattN cores the arm64 build promises, and
# nothing said so. This reads what the APK really carries.
#
# The Xray core's own libraries are named by the aar they come from, so a
# change of name upstream does not break the check. `unzip` can be replaced by
# the UNZIP variable (the tests hand in a stand-in).
set -uo pipefail

apk="${1:?usage: check-apk-contents.sh <apk> <libv2ray.aar> [tag]}"
aar="${2:?usage: check-apk-contents.sh <apk> <libv2ray.aar> [tag]}"
mode="${3:-}"
UNZIP="${UNZIP:-unzip}"
# The ABIs android/app/build.gradle.kts builds for (abiFilters).
abis="arm64-v8a armeabi-v7a x86_64"

if ! list="$("$UNZIP" -Z1 "$apk" 2>/dev/null)" || [ -z "$list" ]; then
  echo "::error::cannot list the files of $apk"
  exit 1
fi

need=(assets/geoip.dat assets/geosite.dat)
for abi in $abis; do need+=("lib/$abi/libhev-socks5-tunnel.so"); done
# sing-box and Xray-PattN are bundled for arm64 only (fetch-libs.sh)
need+=(lib/arm64-v8a/libsingbox.so lib/arm64-v8a/libxraypattn.so)

if [ -f "$aar" ]; then
  core="$("$UNZIP" -Z1 "$aar" 2>/dev/null | sed -n 's#^jni/\([^/]*\)/\([^/]*\.so\)$#\1/\2#p')"
  found=0
  for so in $core; do
    case " $abis " in
      *" ${so%%/*} "*) need+=("lib/$so"); found=1 ;;
    esac
  done
  [ "$found" = 1 ] || need+=("the Xray core's libraries (libv2ray.aar lists none for $abis)")
else
  need+=("the Xray core (app/libs/libv2ray.aar was not fetched)")
fi

missing=()
for n in "${need[@]}"; do
  printf '%s\n' "$list" | grep -Fxq -- "$n" || missing+=("$n")
done

if [ "${#missing[@]}" -eq 0 ]; then
  echo "The APK carries all ${#need[@]} native pieces: ${need[*]}"
  [ -n "${GITHUB_STEP_SUMMARY:-}" ] && echo "APK carries the tunnel, the cores and the geo files (${#need[@]} pieces)" >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi

if [ "$mode" = tag ]; then
  echo "::error::the APK lacks ${#missing[@]} native piece(s): ${missing[*]} — not publishing it"
  exit 1
fi
echo "::warning::the APK lacks ${#missing[@]} native piece(s): ${missing[*]} (not a tag: built anyway)"
exit 0
