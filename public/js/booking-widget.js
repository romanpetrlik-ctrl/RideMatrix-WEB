(function () {
  "use strict";

  // Mounts one fare checker. `origin` is the RideMatrix origin ("" on the app's own page).
  function mount(root, origin) {
    if (!root || root.dataset.mounted === "yes") return;
    root.dataset.mounted = "yes";
    origin = origin || "";

    var form = root.querySelector("[data-widget-form]");
    var status = root.querySelector("[data-widget-status]");
    var estimate = root.querySelector("[data-widget-estimate]");
    var estimateValue = root.querySelector("[data-estimate-value]");
    var tokenInput = root.querySelector("[data-widget-token]");
    var selected = { pickup: null, dropoff: null };
    var estimateTimer = 0;
    var estimateVersion = 0;
    var mapKey = root.dataset.mapsKey || "";
    var dateInput = root.querySelector("#widget-date");
    var hourInput = root.querySelector("#widget-hour");
    var minuteInput = root.querySelector("#widget-minute");

      function announce(message) {
      status.textContent = message;
  }

  function invalidateEstimate() {
    estimateVersion += 1;
    estimate.hidden = true;
    tokenInput.value = "";
    setActionButton(false);
    root.querySelector("[data-estimate-button]").disabled = false;
  }

  // One button: "Get indicative price" until a price is shown, then "Book Now" which submits the start form.
  function setActionButton(hasPrice) {
    root.querySelector("[data-estimate-button]").textContent = hasPrice ? "Book Now" : "Get indicative price";
  }

  function component(components, type, property) {
    var item = components.find(function (entry) {
      return Array.isArray(entry.types) && entry.types.indexOf(type) !== -1;
    });
    if (!item) return "";
    var value = item[property];
    return value && typeof value === "object" ? String(value.text || "").trim() : String(value || "").trim();
  }

  var managedLocations = readManagedLocations();
  var places = null;
  var sessionToken = null;
  var fields = {
    pickup: createField("pickup"),
    dropoff: createField("dropoff")
  };

  function readManagedLocations() {
    var source = root.querySelector("[data-managed-locations]");
    if (!source) return [];
    try {
      var parsed = JSON.parse(source.textContent || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      return [];
    }
  }

  function createField(key) {
    var placeIds = Object.create(null);
    managedLocations.forEach(function (location) {
      var side = location.sides && location.sides[key];
      if (side && side.placeId) placeIds[side.placeId] = true;
    });
    var label = root.querySelector('[data-place-label="' + key + '"]');
    return {
      key: key,
      input: root.querySelector('[data-place-input="' + key + '"]'),
      dropdown: root.querySelector('[data-place-dropdown="' + key + '"]'),
      list: root.querySelector('[data-place-options="' + key + '"]'),
      attribution: root.querySelector('[data-place-attribution="' + key + '"]'),
      label: label,
      prompt: label.textContent,
      managedPlaceIds: placeIds,
      version: 0,
      timer: 0,
      managed: [],
      google: [],
      items: [],
      active: -1
    };
  }

  function managedSideLabel(location, key) {
    var side = location.sides && location.sides[key];
    return side && side.label ? String(side.label) : "";
  }

  function matchingManagedLocations(field, query) {
    var words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return managedLocations.filter(function (location) {
      var haystack = [location.name, location.category, managedSideLabel(location, field.key)].join(" ").toLowerCase();
      return words.every(function (word) { return haystack.indexOf(word) !== -1; });
    }).slice(0, 8).map(function (location) {
      var sideLabel = managedSideLabel(location, field.key);
      var kind = location.kind === "airport" ? "Airport" : (location.category || "Point of interest");
      return {
        type: "managed",
        kind: location.kind,
        managedId: location.id,
        primary: location.name,
        secondary: [kind, sideLabel].filter(Boolean).join(" · "),
        fullText: location.name,
        sideLabel: sideLabel
      };
    });
  }

  function formattableText(value) {
    if (!value) return "";
    return typeof value.text === "string" ? value.text : String(value);
  }

  function newSessionToken() {
    return places && places.AutocompleteSessionToken ? new places.AutocompleteSessionToken() : null;
  }

  function setListOpen(field, open) {
    var show = Boolean(open && field.items.length);
    field.dropdown.hidden = !show;
    field.input.setAttribute("aria-expanded", show ? "true" : "false");
    if (show) {
      field.input.setAttribute("aria-activedescendant", field.list.id + "-" + field.active);
    } else {
      field.input.removeAttribute("aria-activedescendant");
    }
  }

  function renderOptions(field) {
    var items = field.managed.concat(field.google);
    field.items = items;
    field.active = items.length ? Math.min(Math.max(field.active, 0), items.length - 1) : -1;
    field.list.textContent = "";
    items.forEach(function (item, index) {
      var option = document.createElement("li");
      option.id = field.list.id + "-" + index;
      option.className = "booking-widget__option" + (index === field.active ? " is-active" : "");
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", index === field.active ? "true" : "false");
      option.dataset.index = String(index);
      var primary = document.createElement("span");
      primary.className = "booking-widget__option-main";
      primary.textContent = item.primary;
      option.appendChild(primary);
      if (item.secondary) {
        var secondary = document.createElement("span");
        secondary.className = "booking-widget__option-meta";
        secondary.textContent = item.secondary;
        option.appendChild(secondary);
      }
      field.list.appendChild(option);
    });
    field.attribution.hidden = field.google.length === 0;
    setListOpen(field, document.activeElement === field.input);
  }

  function moveActive(field, step) {
    if (!field.items.length) return;
    field.active = (field.active + step + field.items.length) % field.items.length;
    renderOptions(field);
  }

  function scheduleSuggestions(field) {
    window.clearTimeout(field.timer);
    var query = field.input.value.trim();
    var version = field.version;
    field.managed = query.length >= 2 ? matchingManagedLocations(field, query) : [];
    field.google = [];
    field.active = 0;
    renderOptions(field);
    if (query.length < 3 || !places) return;
    field.timer = window.setTimeout(function () { fetchGoogleSuggestions(field, query, version); }, 250);
  }

  function fetchGoogleSuggestions(field, query, version) {
    var request = { input: query, includedRegionCodes: ["gb"] };
    if (sessionToken) request.sessionToken = sessionToken;
    Promise.resolve()
      .then(function () { return places.AutocompleteSuggestion.fetchAutocompleteSuggestions(request); })
      .then(function (result) {
        if (version !== field.version) return;
        var suggestions = result && Array.isArray(result.suggestions) ? result.suggestions : [];
        field.google = suggestions
          .map(function (suggestion) { return suggestion.placePrediction; })
          .filter(function (prediction) { return prediction && !field.managedPlaceIds[prediction.placeId]; })
          .slice(0, 5)
          .map(function (prediction) {
            return {
              type: "google",
              prediction: prediction,
              primary: formattableText(prediction.mainText) || formattableText(prediction.text),
              secondary: formattableText(prediction.secondaryText),
              fullText: formattableText(prediction.text)
            };
          });
        renderOptions(field);
      })
      .catch(function () {
        if (version !== field.version) return;
        field.google = [];
        renderOptions(field);
      });
  }

  function chooseOption(field, item) {
    if (!item) return;
    field.version += 1;
    field.managed = [];
    field.google = [];
    selected[field.key] = null;
    invalidateEstimate();
    renderOptions(field);
    if (item.type === "managed") {
      field.input.value = item.primary;
      selected[field.key] = { kind: item.kind, managedId: item.managedId, placeId: "", label: item.primary, houseNameNumber: "" };
      field.label.textContent = item.sideLabel ? item.primary + " — " + item.sideLabel : item.primary;
      announce("");
      scheduleEstimate();
      return;
    }
    chooseGoogleOption(field, item);
  }

  function chooseGoogleOption(field, item) {
    var version = field.version;
    field.input.value = item.fullText;
    Promise.resolve()
      .then(function () {
        var place = item.prediction.toPlace();
        return Promise.resolve(place.fetchFields({ fields: ["id", "formattedAddress", "addressComponents", "displayName"] }))
          .then(function () { return place; });
      })
      .then(function (place) {
        if (version !== field.version) return;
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
        var placeId = place.id || item.prediction.placeId || "";
        if (!placeId || !address || country !== "GB") {
          selected[field.key] = null;
          announce("Select a complete UK address from the suggestions.");
          return;
        }
        selected[field.key] = { kind: "address", managedId: "", placeId: placeId, label: address, houseNameNumber: house };
        field.label.textContent = address;
        invalidateEstimate();
        announce("");
        scheduleEstimate();
      })
      .catch(function () {
        if (version !== field.version) return;
        selected[field.key] = null;
        announce("That address could not be verified. Select another suggestion.");
      })
      .then(function () {
        sessionToken = newSessionToken();
      });
  }

  function setupField(field) {
    field.input.addEventListener("input", function () {
      field.version += 1;
      selected[field.key] = null;
      field.label.textContent = field.prompt;
      invalidateEstimate();
      scheduleSuggestions(field);
    });
    field.input.addEventListener("keydown", function (event) {
      var open = !field.dropdown.hidden && field.items.length > 0;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (!field.items.length) return;
        event.preventDefault();
        if (open) {
          moveActive(field, event.key === "ArrowDown" ? 1 : -1);
        } else {
          setListOpen(field, true);
        }
      } else if (event.key === "Enter" && open && field.active >= 0) {
        event.preventDefault();
        chooseOption(field, field.items[field.active]);
      } else if (event.key === "Escape" && open) {
        event.preventDefault();
        setListOpen(field, false);
      }
    });
    field.input.addEventListener("focus", function () { setListOpen(field, true); });
    field.input.addEventListener("blur", function () { setListOpen(field, false); });
    // mousedown (not click) selects, and preventDefault keeps focus in the input so it does not blur first.
    field.list.addEventListener("mousedown", function (event) {
      var option = event.target.closest ? event.target.closest("[role='option']") : null;
      if (!option) return;
      event.preventDefault();
      chooseOption(field, field.items[Number(option.dataset.index)]);
    });
  }

  function initPlaces() {
    setupField(fields.pickup);
    setupField(fields.dropoff);
    if (!mapKey || !window.RideMatrixMaps || typeof window.RideMatrixMaps.load !== "function") {
      announce("Address search is unavailable. Please try again later.");
      return;
    }
    window.RideMatrixMaps.load(mapKey, [], { libraries: ["places"] })
      .then(function () { return window.google.maps.importLibrary("places"); })
      .then(function (library) {
        places = library;
        sessionToken = newSessionToken();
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
    fetch(origin + "/public-booking/widget/quote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        serviceDate: dateInput.value,
        serviceTime: time,
        pickupKind: selected.pickup.kind,
        pickupManagedId: selected.pickup.managedId,
        pickupPlaceId: selected.pickup.placeId,
        pickupLabel: selected.pickup.label,
        pickupHouseNameNumber: selected.pickup.houseNameNumber,
        dropoffKind: selected.dropoff.kind,
        dropoffManagedId: selected.dropoff.managedId,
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
        setActionButton(true);
        announce("");
      })
      .catch(function (error) {
        if (version === estimateVersion) announce(error.message || "An indicative price could not be calculated.");
      })
      .finally(function () {
        if (version === estimateVersion) button.disabled = false;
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
    if (tokenInput.value && !estimate.hidden) {
      root.querySelector("[data-widget-start]").submit();
      return;
    }
    requestEstimate(true);
  });

  initPlaces();
  }

  window.RideMatrixBookingWidget = { mount: mount };
  if (document.body && document.body.dataset.widgetPage === "yes") {
    mount(document.querySelector("[data-booking-widget]"), "");
  }
})();
