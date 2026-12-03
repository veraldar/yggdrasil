// /auth/root (desktop 1-tap card, ?e=<enrollment>[#c=<code>]) and /add-root (headless: the code).
// Vanilla, same-origin calls only (CSP script-src 'self'); the code in a fragment never reaches a log.
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var show = function (id, on) { var e = $(id); if (e) e.hidden = !on; };
  var text = function (id, t) { var e = $(id); if (e) e.textContent = t; };
  var state = { id: null, code: "", card: null };

  function api(method, path, body) {
    return fetch(path, {
      method: method, credentials: "same-origin",
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return [r.status, j]; });
    });
  }

  function toLogin() {
    location.replace("/login?next=" + encodeURIComponent(location.pathname + location.search));
  }

  function over(why) {
    ["r-find", "r-card", "r-stepup", "r-done"].forEach(function (s) { show(s, false); });
    text("r-over-why", why);
    show("r-over", true);
  }

  function fill(c) {
    state.card = c;
    state.id = c.id;
    text("r-host", c.name + (c.hostname && c.hostname !== c.name ? " (" + c.hostname + ")" : ""));
    text("r-sys", c.os + " " + c.arch + (c.version ? " · " + c.version : ""));
    text("r-wgfp", c.wg_fp);
    var m = Math.floor((c.expires_in || 0) / 60);
    text("r-left", c.status === "pending" ? (m + " min left") : c.status);
    var needs = !!c.needs_code && !state.code;
    show("r-why-code", !!c.needs_code);
    show("r-code-field", needs);
    if (state.code) $("r-code").value = state.code;
    show("r-find", false);
    show("r-card", true);
    if (c.status !== "pending") over("This computer is no longer waiting (" + c.status + "). Run the installer again.");
  }

  function connect() {
    show("r-err", false);
    var code = state.code || ($("r-code") ? $("r-code").value.replace(/\D/g, "") : "");
    var body = code ? { code: code } : {};
    $("r-connect").disabled = true;
    api("POST", "/t/roots/enroll/" + encodeURIComponent(state.id) + "/approve", body).then(function (res) {
      $("r-connect").disabled = false;
      var st = res[0], j = res[1];
      if (st === 200) {
        text("r-done-name", j.name || "");
        show("r-card", false);
        show("r-done", true);
      } else if (st === 401) {
        toLogin();
      } else if (st === 403 && j.step_up) {
        show("r-card", false);
        show("r-stepup", true);
        // the passkey is the way in when there is no authenticator: no keyboard over it
        if (!(state.pk && state.totp === false)) { $("r-stepup-code").focus(); }
      } else if (st === 410) {
        over(j.error || "This enrollment is over.");
      } else {
        text("r-err", (j.error || ("refused (" + st + ")")) + (j.left !== undefined ? " · " + j.left + " left" : ""));
        show("r-err", true);
        if (st === 403) { state.code = ""; show("r-code-field", true); }
      }
    });
  }

  function afterStepUp(res) {
    if (res[0] === 200) {
      show("r-stepup", false);
      show("r-card", true);
      connect();
    } else {
      text("r-stepup-err", res[1].error || "that did not work");
      show("r-stepup", true);
      show("r-stepup-err", true);
    }
  }

  function stepUp(ev) {
    ev.preventDefault();
    var v = $("r-stepup-code").value.trim();
    // six digits = the authenticator; anything else (XXXX-XXXX…) = a recovery code
    var body = /^[0-9 ]+$/.test(v) ? { totp: v.replace(/\D/g, "") } : { recovery: v };
    api("POST", "/t/auth/step-up", body).then(afterStepUp);
  }

  // a passkey for the step-up (the same two calls the account page makes)
  function b64uToBuf(s) {
    s = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    var bin = atob(s), u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }
  function bufToB64u(b) {
    var u = new Uint8Array(b), s = "";
    for (var i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function passkeyStepUp() {
    var cancelled = [0, { error: "the passkey prompt was closed — nothing changed" }];
    return api("POST", "/t/auth/passkey/begin", { intent: "step-up" }).then(function (b) {
      if (b[0] !== 200) return b;
      var pk = Object.assign({}, b[1].options.publicKey);
      pk.challenge = b64uToBuf(pk.challenge);
      if (pk.allowCredentials) pk.allowCredentials = pk.allowCredentials.map(function (c) { return Object.assign({}, c, { id: b64uToBuf(c.id) }); });
      return navigator.credentials.get({ publicKey: pk }).then(function (c) {
        if (!c) { beacon("passkey.get_error", "step-up", null); return cancelled; }
        return api("POST", "/t/auth/passkey/finish", {
          intent: "step-up", challenge: b[1].challenge,
          credential: {
            id: c.id, rawId: bufToB64u(c.rawId), type: c.type, extensions: {},
            response: {
              authenticatorData: bufToB64u(c.response.authenticatorData), clientDataJSON: bufToB64u(c.response.clientDataJSON),
              signature: bufToB64u(c.response.signature), userHandle: c.response.userHandle ? bufToB64u(c.response.userHandle) : null
            }
          }
        });
      }, function (e) { beacon("passkey.get_error", "step-up", e); return cancelled; });
    });
  }

  // the trunk's flow log hears the passkey prompt's own error (DOMException name) — fire and forget
  function beacon(ev, intent, e) {
    try {
      fetch("/t/obs/ui", {
        method: "POST", credentials: "same-origin", keepalive: true, headers: { "content-type": "application/json" },
        body: JSON.stringify({ ev: ev, intent: intent, name: String((e && e.name) || (e === null ? "null" : "")), page: location.pathname })
      }).catch(function () {});
    } catch (x) { /* never in the way */ }
  }

  // who is approving (the email, or "owner" when the account has none) and which second factors exist
  function whoAmI() {
    api("GET", "/t/me").then(function (res) {
      var a = res[0] === 200 && res[1] && res[1].account;
      text("r-who", (a && a.email) || "owner");
    });
    // only the factors the account has (12-02: a passkey-only owner was asked for a 6-digit code —
    // it can never pass — and locked out); unknown (an error, an older trunk) offers all, as before
    Promise.all([api("GET", "/t/state"), api("GET", "/t/account")]).then(function (rs) {
      var m = (rs[0][1] && rs[0][1].methods) || [];
      var acct = rs[1][0] === 200 && rs[1][1];
      var totp = !(acct && acct.totp && acct.totp.enrolled === false);
      var pk = m.indexOf("passkey") >= 0 && window.PublicKeyCredential && window.isSecureContext;
      state.totp = totp;
      state.pk = !!pk;
      show("r-stepup-passkey", !!pk);
      var ways = (pk ? ["your passkey"] : []).concat(totp ? ["a code from your authenticator"] : [], ["a recovery code"]);
      text("r-stepup-lead", "Connecting a computer needs a fresh second factor on this device: " +
        (ways.length > 1 ? ways.slice(0, -1).join(", ") + ", or " : "") + ways[ways.length - 1] + ".");
      if (!totp) {
        var f = $("r-stepup-code");
        f.placeholder = "XXXX-XXXX-XXXX-XXXX";
        f.setAttribute("inputmode", "text");
        f.setAttribute("autocomplete", "off");
        f.setAttribute("aria-label", "a recovery code");
        if (pk) { $("r-stepup-passkey").classList.add("ok"); }
      }
    });
  }

  function load(id) {
    api("GET", "/t/roots/enroll/" + encodeURIComponent(id)).then(function (res) {
      if (res[0] === 401) return toLogin();
      if (res[0] === 403) return over("Only an admin device can connect a computer.");
      if (res[0] !== 200) return over("No computer is waiting with this link.");
      fill(res[1]);
    });
  }

  function find(ev) {
    ev.preventDefault();
    show("r-find-err", false);
    var code = $("r-find-code").value.replace(/\D/g, "");
    api("POST", "/t/roots/enroll/by-code", { code: code }).then(function (res) {
      var st = res[0], j = res[1];
      if (st === 401) return toLogin();
      if (st === 200) { state.code = code; return fill(j); }
      text("r-find-err", (j.error || "not found") + (j.left !== undefined ? " · " + j.left + " tries left this hour" : ""));
      show("r-find-err", true);
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    // a QR shortcut carries the code in the fragment: read it, then wipe it from the history
    var frag = new URLSearchParams(location.hash.replace(/^#/, ""));
    if (frag.get("c")) {
      state.code = frag.get("c").replace(/\D/g, "").slice(0, 6);
      history.replaceState(null, "", location.pathname + location.search);
    }
    $("r-connect").addEventListener("click", connect);
    $("r-cancel").addEventListener("click", function () {
      if (!state.id) return location.assign("/");
      api("POST", "/t/roots/enroll/" + encodeURIComponent(state.id) + "/refuse", {}).then(function () { over("Refused. That computer will not be connected."); });
    });
    $("r-stepup-form").addEventListener("submit", stepUp);
    $("r-stepup-passkey").addEventListener("click", function () { passkeyStepUp().then(afterStepUp); });
    whoAmI();
    $("r-find-form").addEventListener("submit", find);
    var id = new URLSearchParams(location.search).get("e");
    if (id) load(id); else show("r-find", true);
  });
})();
