// THE PAGE A MAILBOX PROVIDER SENDS A PERSON BACK TO (0.8.2): Orbit Web's own, at EMAIL_CALLBACK_PATH. Microsoft or
// Google sends the browser here with the sign-in's state and its code -- or its own word for why there is none. This
// page keeps exactly those three (each bounded as the finish route bounds it; nothing else the address says, never an
// error's description), for this tab alone (sessionStorage, under EMAIL_SIGN_IN_ANSWER_KEY), takes them out of the
// address bar and the history at once, and hands over to the app (Settings › Connectors), which finishes the sign-in
// through its own route in the person's own session. The page itself asks nothing of Orbit Web: the browser arrives here
// from the provider's site, so the session cookie (SameSite=Strict) is not sent with this arrival -- only with what the
// app, loaded from Orbit Web's own page, asks.
(function (w) {
  "use strict";
  var KEY = "orbit-web.email-sign-in";
  var BOUNDS = { state: 200, code: 4096, error: 100 };
  var query = new w.URLSearchParams(w.location.search);
  var said = function (name) {
    var v = query.get(name);
    return v !== null && v.length > 0 && v.length <= BOUNDS[name] ? v : null;
  };
  var answer = { state: said("state"), code: said("code"), error: said("error") };
  try {
    w.sessionStorage.setItem(KEY, JSON.stringify(answer));
  } catch {
    // A browser that keeps nothing for the page: the code leaves the address bar all the same, and the person is told.
    w.history.replaceState(null, "", w.location.pathname);
    var p = w.document.getElementById("said");
    if (p !== null) p.textContent = "This browser would not keep the sign-in's answer for Orbit Web (its storage is turned off for this site), so the mailbox was not connected. Allow this site's storage, then start again from Settings › Connectors.";
    return;
  }
  w.location.replace("/#/settings/connectors");
})(window);
