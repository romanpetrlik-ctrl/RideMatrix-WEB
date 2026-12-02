(function () {
  "use strict";

  var root = document.querySelector("[data-booking-widget]");
  if (!root) return;

  var form = root.querySelector("[data-widget-form]");
  var status = root.querySelector("[data-widget-status]");
  var estimate = root.querySelector("[data-widget-estimate]");
  var estimateValue = root.querySelector("[data-estimate-value]");
  var tokenInput = root.querySelector("[data-widget-token]");
  var selected = { pickup: null, dropoff: null };
  var selectionVersion = { pickup: 0, dropoff: 0 };
  var estimateTimer = 0;
  var estimateVersion = 0;
  var mapKey = root.dataset.mapsKey || "";
  var dateInput = root.querySelector("#widget-date");
  var hourInput = root.querySelector("#widget-hour");
  var minuteInput = root.querySelector("#widget-minute");

  function resize() {
    var height = Math.ceil(Math.max(root.scrollHeight, document.documentElement.scrollHeight));
    window.parent.postMessage({ type: "ridematrix-booking-widget:resize", height: height }, "*");
  }

  function announce(message) {
    status.textContent = message;
    resize();
  }

  function invalidateEstimate() {
    estimateVersion += 1;
    estimate.hidden = true;
    tokenInput.value = "";
    root.querySelector("[data-estimate-button]").disabled = false;
    resize();
  }

  function component(components, type, property) {
    var item = components.find(function (entry) {
      return Array.isArray(entry.types) && entry.types.indexOf(type) !== -1;
    });
    if (!item) return "";
    var value = item[property];
    return value && typeof value === "object" ? String(value.text || "").trim() : String(value || "").trim();
  }

  function initPlaces() {
    if (!mapKey || !window.RideMatrixMaps || typeof window.RideMatrixMaps.load !== "function") {
      announce("Address search is unavailable. Please try again later.");
      return;
    }
    window.RideMatrixMaps.load(mapKey, [], { libraries: ["places"] })
      .then(function () { return window.google.maps.importLibrary("places"); })
      .then(function (places) {
        ["pickup", "dropoff"].forEach(function (key) {
          var host = root.querySelector('[data-place-host="' + key + '"]');
          var autocomplete = new places.PlaceAutocompleteElement();
          autocomplete.includedRegionCodes = ["gb"];
          autocomplete.setAttribute("aria-label", key === "pickup" ? "Pickup address" : "Drop-off address");
          host.replaceChildren(autocomplete);
          autocomplete.addEventListener("input", function () {
            selectionVersion[key] += 1;
            selected[key] = null;
            invalidateEstimate();
          });
          autocomplete.addEventListener("gmp-select", function (event) {
            var version = ++selectionVersion[key];
            selected[key] = null;
            invalidateEstimate();
            var prediction = event.placePrediction || (event.detail && event.detail.placePrediction);
            if (!prediction || typeof prediction.toPlace !== "function") {
              selected[key] = null;
              announce("Select an address from the Google Places suggestions.");
              return;
            }
            var place = prediction.toPlace();
            Promise.resolve(place.fetchFields({ fields: ["id", "formattedAddress", "addressComponents", "displayName"] }))
              .then(function () {
                if (version !== selectionVersion[key]) return;
                var address = place.formattedAddress || "";
                var components = Array.isArray(place.addressComponents) ? place.addressComponents : [];
                var country = component(components, "country", "shortText").toUpperCase();
                var house = [
                  component(components, "subpremise", "longText"),
                  component(components, "premise", "longText"),
                  component(components, "street_number", "longText")
                ].filter(function (value, index, list) { return value && list.indexOf(value) === index; }).join(", ")
                  || String(place.displayName && place.displayName.text || "").trim()
                  || address.split(",")[0].trim();
                var placeId = place.id || prediction.id || prediction.placeId || "";
                if (!placeId || !address || country !== "GB") {
                  selected[key] = null;
                  announce("Select a complete UK address from the suggestions.");
                  return;
                }
                selected[key] = { placeId: placeId, label: address, houseNameNumber: house };
                root.querySelector('[data-place-label="' + key + '"]').textContent = address;
                invalidateEstimate();
                announce("");
                scheduleEstimate();
              })
              .catch(function () {
                if (version !== selectionVersion[key]) return;
                selected[key] = null;
                announce("That address could not be verified. Select another suggestion.");
              });
          });
        });
        announce("");
      })
      .catch(function () {
        announce("Address search is unavailable. Please try again later.");
      });
  }

  function londonDateTime(date) {
    var parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(date).map(function (part) { return [part.type, part.value]; }));
    return {
      date: parts.year + "-" + parts.month + "-" + parts.day,
      time: parts.hour + ":" + parts.minute
    };
  }
  function selectedServiceTime() {
    return hourInput.value && minuteInput.value ? hourInput.value + ":" + minuteInput.value : "";
  }
  dateInput.min = londonDateTime(new Date()).date;
  var initialTime = londonDateTime(new Date(Math.ceil(Date.now() / 300000) * 300000)).time.split(":");
  hourInput.value = initialTime[0];
  minuteInput.value = initialTime[1];
  dateInput.addEventListener("input", invalidateEstimate);
  hourInput.addEventListener("change", invalidateEstimate);
  minuteInput.addEventListener("change", invalidateEstimate);

  function requestEstimate(showValidation) {
    if (!selected.pickup || !selected.dropoff) {
      if (showValidation) announce("Select both pickup and drop-off addresses from the suggestions.");
      return;
    }
    var time = selectedServiceTime();
    if (!dateInput.value || !time) {
      if (showValidation) announce("Choose a date and time for your journey.");
      return;
    }
    var button = root.querySelector("[data-estimate-button]");
    invalidateEstimate();
    var version = estimateVersion;
    button.disabled = true;
    announce("Calculating your indicative price…");
    fetch("/public-booking/widget/quote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        serviceDate: dateInput.value,
        serviceTime: time,
        pickupPlaceId: selected.pickup.placeId,
        pickupLabel: selected.pickup.label,
        pickupHouseNameNumber: selected.pickup.houseNameNumber,
        dropoffPlaceId: selected.dropoff.placeId,
        dropoffLabel: selected.dropoff.label,
        dropoffHouseNameNumber: selected.dropoff.houseNameNumber
      })
    })
      .then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (body) {
          if (!response.ok || !body.ok) throw new Error(body.message || "An indicative price could not be calculated.");
          return body;
        });
      })
      .then(function (body) {
      if (version !== estimateVersion) return;
      tokenInput.value = body.token;
        estimateValue.textContent = Number(body.estimate.minimum) === Number(body.estimate.maximum)
          ? "£" + body.estimate.minimum
          : "£" + body.estimate.minimum + " – £" + body.estimate.maximum;
        estimate.hidden = false;
        announce("");
      })
      .catch(function (error) {
        if (version === estimateVersion) announce(error.message || "An indicative price could not be calculated.");
      })
      .finally(function () {
        if (version === estimateVersion) button.disabled = false;
        resize();
      });
  }

  function scheduleEstimate() {
    window.clearTimeout(estimateTimer);
    if (!selected.pickup || !selected.dropoff || !dateInput.value || !selectedServiceTime()) return;
    estimateTimer = window.setTimeout(function () { requestEstimate(false); }, 350);
  }

  dateInput.addEventListener("input", scheduleEstimate);
  hourInput.addEventListener("change", scheduleEstimate);
  minuteInput.addEventListener("change", scheduleEstimate);
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    window.clearTimeout(estimateTimer);
    requestEstimate(true);
  });

  if (typeof ResizeObserver === "function") new ResizeObserver(resize).observe(root);
  window.addEventListener("load", resize);
  initPlaces();
})();
