(function () {
  "use strict";

  var STORAGE_KEY = "rm-auto-refresh-minutes";
  var RETRY_MS = 30 * 1000;

  function isBusy() {
    var active = document.activeElement;
    if (active && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName) && active.id !== "auto-refresh-interval") return true;
    if (document.querySelector("details[open]")) return true;
    var dirty = Array.prototype.some.call(document.querySelectorAll("input[type=text], input[type=search], textarea"), function (input) {
      return input.value && input.value !== input.defaultValue;
    });
    return dirty;
  }

  function schedule(control, minutes) {
    window.clearTimeout(control.timer);
    if (!minutes) return;
    control.timer = window.setTimeout(function tick() {
      if (isBusy()) {
        control.timer = window.setTimeout(tick, RETRY_MS);
        return;
      }
      window.location.reload();
    }, minutes * 60 * 1000);
  }

  function init() {
    var select = document.getElementById("auto-refresh-interval");
    if (!select) return;
    var control = { timer: null };
    var saved = window.localStorage ? window.localStorage.getItem(STORAGE_KEY) : null;
    if (saved !== null && Array.prototype.some.call(select.options, function (o) { return o.value === saved; })) {
      select.value = saved;
    }
    schedule(control, Number(select.value));
    select.addEventListener("change", function () {
      if (window.localStorage) window.localStorage.setItem(STORAGE_KEY, select.value);
      schedule(control, Number(select.value));
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
