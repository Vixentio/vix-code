// Vix Code's look at a finished app's page (src-tauri/src/browser.rs, `browser_check_page`). Added at document start, after
// the console recorder, to the one hidden page that check opens; no page of the person's or an agent's has it. What the
// page asks its own address for and doesn't get joins the console's errors: a file that didn't load, a request that
// failed or was answered with an error. Not a 401 or a 403, which an app answers anyone who isn't signed in. It sends
// nothing anywhere.
(() => {
  const say = console.error.bind(console);
  const failed = (address, how) => {
    try {
      const url = new URL(address, document.baseURI);
      if (url.origin === location.origin) say(`${url.pathname} ${how}`);
    } catch { /* No address. */ }
  };
  const answered = (address, status) => { if (status >= 400 && status !== 401 && status !== 403) failed(address, `was answered with ${status}`); };
  addEventListener("error", (event) => {
    const from = event.target;
    if (from instanceof Element) failed(from.src || from.href, "didn't load");
  }, true);
  const { fetch } = window;
  window.fetch = function (...args) {
    const answer = fetch.apply(this, args);
    answer.then((got) => answered(got.url, got.status), (error) => {
      if (error?.name !== "AbortError") failed(args[0]?.url ?? args[0], "wasn't answered");
    });
    return answer;
  };
  const { send } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener("loadend", () => { if (this.responseURL) answered(this.responseURL, this.status); });
    return send.apply(this, args);
  };
  // WebKit doesn't say what the page itself was answered with, so it's asked for once more.
  const page = location.href;
  addEventListener("load", () => { window.fetch(page).catch(() => {}); });
})();
