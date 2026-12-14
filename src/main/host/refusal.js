'use strict';
/**
 * What a connect says when the core did not pass its config — the answer of
 * xrayManager.validateWithFallback(), `check` — in the user's language. One
 * text for both hosts (plan 01 A7, the first piece of Part B step 11):
 * main.js and service.js each carried their own copy, and the desktop's had
 * lost two of the service's cases — a server that needs Xray-PattN fell
 * through to the core's bare error, and a check the kernel killed read as a
 * config error.
 *
 *   refusalOf(check, lang) → { message, killed, refused }
 *
 * `message` is the whole of what the user is told. Only Error.message crosses
 * the IPC boundary and the web bridge, so the words ARE the signal: the
 * renderer offers the download on the (untranslated) product name in them —
 * "Xray-PattN" is in both languages for that reason. `killed`: the check
 * never gave a verdict (the kernel's OOM killer, Go out of memory: see
 * xrayManager.validate) — said as such, and retried at the caller's own pace.
 * `refused`: the core's verdict on this config, which no quick retry changes
 * (the router's boot loop and recovery hold it — service.js holdRefused); not
 * when the check could not even run (the binary gone or being replaced, the
 * process short of memory or descriptors): that comes back by itself.
 *
 * Pure: no store, no Electron, nothing said — the host logs the core's own
 * words ('Config rejected by xray: …') and throws `message`.
 */
const { pattnOobWhat } = require('../xrayManager');
const { geoCodeHint } = require('../geoCheck');

/** A check that never ran: not the core's verdict (see `refused`). */
const NEVER_RAN = /binary not found|\bE(NOENT|TXTBSY|NOMEM|AGAIN|MFILE|NFILE)\b/;

function refusalOf(check, lang) {
  const en = lang === 'en';
  check = check || {};
  // Its check never gave a verdict: killed (the kernel's OOM killer on a 512 MB
  // router) or out of memory in Go's runtime. Memory freed by the next try lets it finish.
  if (check.killed) {
    return { killed: true, refused: false, message: (en ? 'The config check did not finish: ' : 'بررسی کانفیگ تمام نشد: ') + check.error };
  }
  const refused = (message) => ({ killed: false, refused: true, message });
  // ECH on an official core older than 25.8.3 with no Xray-PattN to run it:
  // that core would pass the config and connect without ECH — what to update is the message.
  if (check.echUnsupported) {
    return refused(en
      ? `This server uses ECH, which Xray ${check.coreVersion} does not know (it would connect without it) — update Xray under Settings → Required files`
      : `این سرور از ECH استفاده می‌کند و Xray ${check.coreVersion} آن را نمی‌شناسد (بدون ECH وصل می‌شد) — از تنظیمات ← فایل‌های موردنیاز، Xray را به‌روز کن`);
  }
  // MASQUE on a core older than it (26.9.30; a WARP account 26.10.10) and no
  // other core new enough: the old core refuses it in words that name no
  // version, or dials WARP without its key.
  if (check.masqueUnsupported) {
    return refused(en
      ? `This MASQUE server needs Xray ${check.need} or newer — update it under Settings → Required files`
      : `این سرور MASQUE است و به Xray نسخهٔ ≥ ${check.need} نیاز دارد — از تنظیمات ← فایل‌های موردنیاز به‌روزش کن`);
  }
  // An ECH outbound on a core older than 26.10.10 and no other core new
  // enough: the query's certificate check would fail and the server never get its ECH key.
  if (check.echOutboundUnsupported) {
    return refused(en
      ? `This server's ECH outbound needs Xray ${check.need} or newer — update it under Settings → Required files`
      : `خروجی ECH این سرور به Xray نسخهٔ ≥ ${check.need} نیاز دارد — از تنظیمات ← فایل‌های موردنیاز به‌روزش کن`);
  }
  // dialMode's OOB bytes or the merge mask (Xray-PattN 26.10.27 and newer),
  // its TTLs (26.11.30) or Decoy222 (26.12.14) — xrayManager.pattnOobNeeds —
  // with no PattN to run them — install it — or one too old — update it
  // (`need`: the version for what it lacks; the window opens Required files on
  // "Xray-PattN <version>", app.js).
  if (check.pattnOob) {
    const what = pattnOobWhat(check.pattnOob, en ? 'en' : 'fa');
    if (check.pattnOutdated) {
      return refused(en
        ? `Xray-PattN ${check.coreVersion} does not know ${what} (${check.need} and newer do) — update it under Settings → Required files`
        : `Xray-PattN ${check.coreVersion} ${what} را نمی‌شناسد (از ${check.need} به بعد می‌شناسد) — از تنظیمات ← فایل‌های موردنیاز به‌روزش کن`);
    }
    const dial = check.pattnOob.some((n) => n !== 'merge');
    return refused(en
      ? `This server’s ${what} needs Xray-PattN ${check.need} or newer (the official core ${dial ? 'would dial without it' : 'does not know it'}) — install it under Settings → Required files`
      : `${what} این سرور به Xray-PattN نسخهٔ ≥ ${check.need} نیاز دارد (هستهٔ رسمی ${dial ? 'بدون آن وصل می‌شد' : 'آن را نمی‌شناسد'}) — از تنظیمات ← فایل‌های موردنیاز نصبش کن`);
  }
  // The fork's finalmask, refused by the official core, and no fork to fall
  // back to (xrayManager.validateWithFallback): what to install is the
  // message. (finalmaskIgnored: an official core older than 26.3.27 passes the
  // config — finalmask is an unknown key to it — and would run it unmasked.)
  if (check.pattnNeeded) {
    const why = check.finalmaskIgnored
      ? (en ? `the official core ${check.coreVersion} does not know finalmask and would run it without its mask`
        : `هستهٔ رسمی ${check.coreVersion} finalmask را نمی‌شناسد و آن را بدون ماسکش اجرا می‌کرد`)
      : (en ? `the official core refuses it: ${check.error}` : `هستهٔ رسمی آن را رد می‌کند: ${check.error}`);
    return refused(en
      ? `This server needs Xray-PattN — install it under Settings → Required files (${why})`
      : `این سرور به Xray-PattN نیاز دارد — از تنظیمات ← فایل‌های موردنیاز نصبش کن (${why})`);
  }
  // The official core refuses plaintext VLESS/Trojan to public addresses and
  // the fork that accepts them is not installed — say so.
  const hint = check.plaintextRejected
    ? (en
      ? ' — this config has no TLS; the official core refuses it. Install Xray-PattN under Settings → Required files.'
      : ' — این کانفیگ TLS ندارد و هستهٔ رسمی آن را رد می‌کند. Xray-PattN را از تنظیمات → فایل‌های موردنیاز نصب کن.')
    : ''
    // A geo code the data files do not carry refuses the whole config, and
    // the core's own line reads like the files are missing (see geoCheck.js).
    + geoCodeHint(check.error, en ? 'en' : 'fa');
  return {
    killed: false,
    refused: !NEVER_RAN.test(String(check.error || '')),
    message: (en ? 'Config error: ' : 'خطای کانفیگ: ') + check.error + hint
  };
}

/**
 * A connect refused before anything starts: the core's own verdict on the
 * config (Xray-PattN needed among them), a plan that cannot be built. No
 * quick retry changes that — a file installed, an edit or a subscription
 * refresh does — so the router's boot loop and recovery say it as an error
 * and try again rarely (service.js holdRefused), instead of "Waiting for
 * internet…" every 15-60 s. A binary missing is not one: it may be back in a
 * minute. (The service's own helper until plan 01 Part B step 1.)
 */
const refusal = (e) => Object.assign(e instanceof Error ? e : new Error(String(e)), { refused: true });

module.exports = { refusalOf, refusal };
