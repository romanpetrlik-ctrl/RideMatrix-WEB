(function () {
  "use strict";

  var script = document.currentScript;
  if (!script) return;
  var origin = new URL(script.src, document.baseURI).origin;
  var target = script.dataset.target ? document.getElementById(script.dataset.target) : script.parentElement;
  if (!target) return;

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var element = document.createElement("script");
      element.src = src;
      element.async = false;
      element.onload = resolve;
      element.onerror = function () { reject(new Error("Could not load " + src)); };
      document.head.appendChild(element);
    });
  }

  var stylesheet = document.createElement("link");
  stylesheet.rel = "stylesheet";
  document.head.appendChild(stylesheet);
  var assetQuery = "";

  var host = document.createElement("div");
  host.className = "rm-booking-widget-host";
  target.appendChild(host);

  fetch(origin + "/booking-widget?fragment=1", { credentials: "omit", mode: "cors" })
    .then(function (response) {
      if (!response.ok) throw new Error("Fare checker markup could not be loaded.");
      return response.text();
    })
    .then(function (markup) {
      host.innerHTML = markup;
      // The markup carries the asset version it was rendered with; the script and stylesheet must use the same one.
      var root = host.querySelector("[data-booking-widget]");
      var version = root ? root.dataset.widgetAssetVersion || "" : "";
      assetQuery = version ? "?v=" + encodeURIComponent(version) : "";
      stylesheet.href = origin + "/css/booking-widget.css" + assetQuery;
      if (window.RideMatrixMaps) return null;
      return loadScript(origin + "/js/google-map-preview.js");
    })
    .then(function () {
      if (window.RideMatrixBookingWidget) return null;
      return loadScript(origin + "/js/booking-widget.js" + assetQuery);
    })
    .then(function () {
      window.RideMatrixBookingWidget.mount(host.querySelector("[data-booking-widget]"), origin);
    })
    .catch(function () {
      host.textContent = "The fare checker is temporarily unavailable. Please try again later.";
    });
})();
