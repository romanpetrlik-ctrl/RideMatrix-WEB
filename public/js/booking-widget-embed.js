(function () {
  "use strict";

  var script = document.currentScript;
  if (!script) return;
  var origin = new URL(script.src, window.location.href).origin;
  var target = script.dataset.target ? document.getElementById(script.dataset.target) : script.parentElement;
  if (!target) return;

  var frame = document.createElement("iframe");
  frame.src = new URL("/booking-widget", origin).toString();
  frame.title = "Book a journey";
  frame.loading = "lazy";
  frame.referrerPolicy = "no-referrer";
  frame.style.display = "block";
  frame.style.width = "100%";
  frame.style.maxWidth = script.dataset.maxWidth || "100%";
  frame.style.height = "440px";
  frame.style.border = "0";
  frame.style.marginInline = "auto";
  target.appendChild(frame);

  window.addEventListener("message", function (event) {
    if (event.origin !== origin || event.source !== frame.contentWindow) return;
    var data = event.data;
    if (!data || data.type !== "ridematrix-booking-widget:resize") return;
    var height = Number(data.height);
    if (Number.isFinite(height) && height >= 200 && height <= 2000) {
      frame.style.height = Math.ceil(height) + "px";
    }
  });
})();
