// THE PAGE MICROSOFT SENDS A PERSON BACK TO (0.9.0, ADR 0067 F9): Orbit Web's own, at MICROSOFT_CALLBACK_PATH, the one
// address the installation's app is registered with. Microsoft sends the browser here with the sign-in's state and its code
// -- or its own word for why there is none. The state begins with what the person went there for (MICROSOFT_ERRANDS), and
// this page goes by that alone: it keeps exactly those three (each bounded as the finish routes bound them; nothing else the
// address says, never an error's description) for this tab alone, under the name the part of Orbit Web it is for looks
// under, and hands over to it in place of itself, so none of it stays in the address bar or the history. The page itself
// asks nothing of Orbit Web: the browser arrives here from Microsoft's site, so the session cookie (SameSite=Strict) is not
// sent with this arrival -- only with what the app, loaded from Orbit Web's own page, asks. The server holds the whole state
// to the sign-in it was made for: this page's guess can send an answer to the wrong part, and no further.
//
// An administrator who allowed Orbit Web for their organization comes back here too, and has no Orbit Web to go to: they
// read one sentence, and nothing is kept.
(function (w) {
  "use strict";
  var PARTS = {
    teams: { key: "orbit-web.teams-sign-in", page: "/#/settings/connections", again: "Settings › Connections" },
    mailbox: { key: "orbit-web.email-sign-in", page: "/#/settings/connectors", again: "Settings › Connectors" },
    sign_in: { key: "orbit-web.microsoft-sign-in", page: "/", again: "the sign-in page" },
  };
  var BOUNDS = { state: 200, code: 4096, error: 100 };
  var query = new w.URLSearchParams(w.location.search);
  var given = function (name) {
    var v = query.get(name);
    return v !== null && v.length > 0 && v.length <= BOUNDS[name] ? v : null;
  };
  // What there is to read here is said here, and what Microsoft sent leaves the address bar.
  var say = function (text, back) {
    w.history.replaceState(null, "", w.location.pathname);
    var p = w.document.getElementById("said");
    if (p !== null) p.textContent = text;
    var link = w.document.getElementById("back");
    if (link !== null) link.hidden = !back;
  };
  var answer = { state: given("state"), code: given("code"), error: given("error") };
  var errand = (answer.state || "").split(".")[0];
  if (errand === "approval" && query.has("error")) {
    say("Orbit Web was not allowed for your organization, and nothing was changed. To allow it after all, open the link you were sent again.", false);
    return;
  }
  if (errand === "approval" && query.has("admin_consent")) {
    say("Thank you: Orbit Web is allowed for your organization. Whoever sent you the link can add their account now. You can close this page.", false);
    return;
  }
  var part = Object.prototype.hasOwnProperty.call(PARTS, errand) ? PARTS[errand] : null;
  if (part === null) {
    say("Microsoft sends you to this page at the end of a sign-in. There is none to finish here.", true);
    return;
  }
  try {
    w.sessionStorage.setItem(part.key, JSON.stringify(answer));
  } catch {
    say("This browser would not keep Microsoft's answer for Orbit Web (its storage is turned off for this site), so the sign-in was not finished. Allow this site's storage, then start again from " + part.again + ".", true);
    return;
  }
  w.location.replace(part.page);
})(window);
