((root, factory) => {
  const logic = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = logic;
  } else {
    root.RideMatrixNewBooking = logic;
    if (typeof document !== "undefined") logic.init(document);
  }
})(globalThis, () => {
  const STOP_ORDER = ["pickup", "via1", "via2", "dropoff"];
  const STOP_TITLES = { pickup: "Pickup", via: "Via", dropoff: "Drop-off" };
  const STATUS_LABELS = {
    applied: "Applied",
    zero: "Configured £0.00",
    "not-applicable": "Not applicable",
    unresolved: "Unresolved"
  };

  const plural = (count, singular, pluralForm) => `${count} ${count === 1 ? singular : pluralForm}`;

  /** Mirrors cargoSummary() in src/services/new-bookings.ts. */
  function cargoSummary(counts, childSeat, booster) {
    const value = (key) => Number(counts[key]) || 0;
    const passengers = value("adults") + value("children");
    const bagTypes = [
      ["XL", value("xlBaggage")],
      ["L", value("lBaggage")],
      ["Cabin", value("cabinHandBags")],
      ["Backpack", value("backpacks")]
    ];
    const bags = bagTypes.reduce((sum, [, count]) => sum + count, 0);
    const parts = [
      `${plural(passengers, "passenger", "passengers")} (${plural(value("adults"), "adult", "adults")}, ${plural(value("children"), "child", "children")})`,
      ...(bags ? [`${plural(bags, "bag", "bags")} (${bagTypes.filter(([, count]) => count > 0).map(([label, count]) => `${label} ${count}`).join(", ")})`] : []),
      plural(value("sportsEquipment"), "sports item", "sports items")
    ];
    const seats = [childSeat ? "child seat" : "", booster ? "booster" : ""].filter(Boolean);
    parts.push(seats.length ? `Requires ${seats.join(" and ")}` : "No child seat or booster");
    return parts.join(" · ");
  }

  /** Passenger values while synchronized follow the manager; otherwise the passenger's own values are kept. */
  /** @param {{name: string, phone: string, email: string}} manager
   * @param {{name: string, phone: string, email: string}} passenger
   * @param {boolean} passengerIsManager
   */
  function passengerState(manager, passenger, passengerIsManager) {
    return passengerIsManager
      ? { name: manager.name, phone: manager.phone, email: manager.email, readOnly: true }
      : { name: passenger.name, phone: passenger.phone, email: passenger.email, readOnly: false };
  }

  function formatDuration(seconds) {
    const minutes = Math.round(Number(seconds) / 60);
    return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
  }

  function activeStopKeys(viaActive) {
    return STOP_ORDER.filter((key) => (key !== "via1" && key !== "via2") || Boolean(viaActive[key]));
  }

  function nextViaToAdd(viaActive) {
    if (!viaActive.via1) return "via1";
    if (!viaActive.via2) return "via2";
    return null;
  }

  /** Removing Via 1 while Via 2 is active moves Via 2 up so the route order is preserved without gaps. */
  function removeVia(viaActive, key) {
    if (key === "via1" && viaActive.via2) return { via1: true, via2: false, shiftVia2IntoVia1: true };
    return { via1: key === "via1" ? false : Boolean(viaActive.via1), via2: key === "via2" ? false : Boolean(viaActive.via2), shiftVia2IntoVia1: false };
  }

  function routeSummary(route) {
    if (!route || route.status !== "resolved") {
      return {
        distance: "Unresolved",
        duration: "Unresolved",
        charges: "Unresolved",
        message: route && route.message ? route.message : ""
      };
    }
    const warnings = [
      ...(route.tollsReported ? ["Tolls reported on route"] : []),
      ...(route.zones || []).map((zone) => `Enters ${zone.label}`),
      ...(route.tunnelCrossings || []).map((crossing) => `${crossing.label} (${crossing.direction})`)
    ];
    return {
      distance: `${Number(route.distanceMiles).toFixed(2)} miles`,
      duration: formatDuration(route.durationSeconds),
      charges: warnings.length ? warnings.join("; ") : "None detected",
      message: ""
    };
  }

  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);

  function formatAmount(amount) {
    if (amount === null || amount === undefined) return "—";
    const text = String(amount);
    return text.startsWith("-") ? `−£${text.slice(1)}` : `£${text}`;
  }

  function formatFareAmount(amount) {
    if (amount === null || amount === undefined) return "—";
    const text = String(amount);
    const oneDecimal = text.replace(/(\.\d)0$/, "$1");
    return text.startsWith("-") ? `−£${oneDecimal.slice(1)}` : `£${oneDecimal}`;
  }

  /**
   * Mirrors src/views/partials/booking-price-breakdown.ejs.
   * @param {any} price
   * @param {boolean} [publicBooking]
   */
  function priceBreakdownHtml(price, publicBooking = false, returnPrice = null, combinedStatus = null, combinedTotal = null) {
    if (!price) {
      return '<div class="booking-price" data-booking-price data-price-status="pending"><p class="booking-price__pending" data-booking-price-pending>Select pickup, drop-off and a service date/time to calculate the itemized price.</p></div>';
    }
    const renderPriceTable = (journeyPrice, title, totalLabel, showCombinedTotal = false) => {
      if (!journeyPrice) return "";
      const visibleLines = journeyPrice.lines.filter((line) => line.status !== "not-applicable" && (line.amount === null || line.amount === undefined || Number(line.amount) !== 0));
      const rows = visibleLines.map((line) => `<tr class="booking-price__line booking-price__line--${escapeHtml(line.status)}" data-price-line="${escapeHtml(line.type)}" data-price-line-status="${escapeHtml(line.status)}">`
        + `<th scope="row">${escapeHtml(line.label)}</th>`
        + `<td><span class="booking-price__status booking-price__status--${escapeHtml(line.status)}">${escapeHtml(STATUS_LABELS[line.status] || line.status)}</span></td>`
        + (publicBooking ? "" : `<td class="booking-price__basis">${escapeHtml(line.basis)}</td>`)
        + `<td class="booking-price__amount">${escapeHtml(formatAmount(line.amount))}</td></tr>`).join("");
      const unresolved = visibleLines.filter((line) => line.status === "unresolved").length;
      const total = journeyPrice.status === "complete" ? escapeHtml(formatFareAmount(journeyPrice.total)) : "Not confirmed";
      return `<section class="booking-price" data-booking-price data-price-status="${escapeHtml(journeyPrice.status)}">`
        + (title ? `<h3>${escapeHtml(title)}</h3>` : "")
        + '<table class="booking-price__table"><caption class="visually-hidden">Itemized price breakdown</caption>'
        + (publicBooking
          ? '<thead><tr><th scope="col">Item</th><th scope="col">Status</th><th scope="col" class="booking-price__amount">Amount</th></tr></thead>'
          : '<thead><tr><th scope="col">Item</th><th scope="col">Status</th><th scope="col">Basis</th><th scope="col" class="booking-price__amount">Amount</th></tr></thead>')
        + `<tbody>${rows}</tbody>`
        + `<tfoot><tr class="booking-price__total"${hasReturn ? "" : ' data-price-total'}><th scope="row" colspan="${publicBooking ? 2 : 3}">${escapeHtml(totalLabel)}</th><td class="booking-price__amount"><strong>${total}</strong></td></tr></tfoot></table>`
        + (journeyPrice.status === "complete" ? "" : `<p class="notice notice--critical booking-price__incomplete" role="status">Price incomplete: ${plural(unresolved, "item", "items")} unresolved.</p>`)
        + "</section>";
    };
    const hasReturn = Boolean(returnPrice);
    const status = combinedStatus || price.status;
    const total = status === "complete"
      ? formatFareAmount(combinedTotal !== null && combinedTotal !== undefined ? combinedTotal : price.total)
      : "Not confirmed";
    return renderPriceTable(price, hasReturn ? "Outbound journey" : "", hasReturn ? "Outbound total" : "Total payable")
      + (hasReturn ? renderPriceTable(returnPrice, "Return journey", "Return total") : "")
      + (hasReturn ? `<p class="booking-price__total" data-price-total><strong>Combined total:</strong> ${escapeHtml(total)}</p>` : "");
  }

  function stopListHtml(stops) {
    return stops.map((stop) => `<li><strong>${escapeHtml(STOP_TITLES[stop.type] || stop.type)}:</strong> ${escapeHtml(stop.label)}${stop.coordinatesVerified ? "" : " (unverified — no coordinates)"}</li>`).join("");
  }

  function init(doc) {
    const start = () => {
      const form = doc.querySelector("[data-new-booking-form]");
      if (form) wireForm(doc, form);
    };
    if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", start);
    else start();
  }

  function wireForm(doc, form) {
    const $ = (selector) => form.querySelector(selector);
    const $$ = (selector) => Array.prototype.slice.call(form.querySelectorAll(selector));
    const publicBooking = form.getAttribute("data-public-booking") === "true";
    const serviceHour = $("[data-service-time-hour]");
    const serviceMinute = $("[data-service-time-minute]");
    const serviceTime = $("[data-service-time]");
    const returnToggle = $("[data-return-toggle]");
    const returnFields = $("[data-return-fields]");
    const returnDate = $("#returnServiceDate");
    const returnHour = $("[data-return-time-hour]");
    const returnMinute = $("[data-return-time-minute]");
    const returnTime = $("[data-return-service-time]");
    const syncTime = (hour, minute, hidden) => {
      if (hour && minute && hidden) hidden.value = `${hour.value}:${minute.value}`;
    };
    const syncReturnFields = () => {
      const enabled = returnToggle.checked;
      returnFields.hidden = !enabled;
      returnDate.required = enabled;
      returnHour.required = enabled;
      returnMinute.required = enabled;
      if (enabled) {
        if (!returnDate.value) {
          returnDate.value = $("#serviceDate").value;
          returnHour.value = serviceHour.value;
          returnMinute.value = serviceMinute.value;
        }
      }
      syncTime(returnHour, returnMinute, returnTime);
    };
    serviceHour.addEventListener("change", () => syncTime(serviceHour, serviceMinute, serviceTime));
    serviceMinute.addEventListener("change", () => syncTime(serviceHour, serviceMinute, serviceTime));
    returnHour.addEventListener("change", () => syncTime(returnHour, returnMinute, returnTime));
    returnMinute.addEventListener("change", () => syncTime(returnHour, returnMinute, returnTime));
    returnToggle.addEventListener("change", syncReturnFields);
    syncTime(serviceHour, serviceMinute, serviceTime);
    syncReturnFields();
    const managerSelect = $("[data-manager-select]");
    const customerSearchContainer = $("[data-customer-search-container]");
    const customerSearch = $("[data-customer-search]");
    const customerSearchResults = $("[data-customer-search-results]");
    const customerSearchStatus = $("[data-customer-search-status]");
    const createCustomerButton = $("[data-create-new-customer-button]");
    if (!publicBooking && customerSearchContainer && customerSearch && customerSearchResults && customerSearchStatus && managerSelect) {
      customerSearchContainer.hidden = false;
      managerSelect.hidden = true;
      managerSelect.required = false;
      managerSelect.tabIndex = -1;
      managerSelect.setAttribute("aria-hidden", "true");
      customerSearch.required = true;

      const normaliseCustomerSearch = (value) => String(value || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
      const customerOptions = Array.prototype.slice.call(managerSelect.options)
        .filter((option) => option.value && !option.disabled);
      let activeCustomerIndex = -1;
      const closeCustomerResults = () => {
        customerSearchResults.hidden = true;
        customerSearch.setAttribute("aria-expanded", "false");
        customerSearch.removeAttribute("aria-activedescendant");
        activeCustomerIndex = -1;
      };
      const selectCustomer = (option) => {
        if (!option) return;
        managerSelect.value = option.value;
        customerSearch.value = option.textContent.trim();
        customerSearch.setCustomValidity("");
        closeCustomerResults();
        managerSelect.dispatchEvent(new Event("change", { bubbles: true }));
      };
      const setActiveCustomer = (index) => {
        const options = customerSearchResults.querySelectorAll("[data-customer-option]");
        if (!options.length) return;
        activeCustomerIndex = (index + options.length) % options.length;
        options.forEach((option, optionIndex) => {
          option.setAttribute("aria-selected", optionIndex === activeCustomerIndex ? "true" : "false");
        });
        const activeOption = options[activeCustomerIndex];
        customerSearch.setAttribute("aria-activedescendant", activeOption.id);
        activeOption.scrollIntoView({ block: "nearest" });
      };
      const renderCustomerResults = () => {
        const query = customerSearch.value.trim();
        customerSearchResults.replaceChildren();
        activeCustomerIndex = -1;
        if (!query || customerSearch.value === managerSelect.selectedOptions[0]?.textContent.trim()) {
          closeCustomerResults();
          return;
        }

        const normalisedQuery = normaliseCustomerSearch(query);
        const allMatches = customerOptions
          .filter((option) => normaliseCustomerSearch(option.textContent).includes(normalisedQuery))
        const matches = allMatches.slice(0, 8);
        if (!allMatches.length) {
          customerSearchStatus.textContent = "No customers found. Try a different name, business or email.";
          closeCustomerResults();
          return;
        }

        matches.forEach((option, index) => {
          const result = doc.createElement("button");
          result.type = "button";
          result.id = `customer-search-option-${index}`;
          result.setAttribute("role", "option");
          result.setAttribute("aria-selected", "false");
          result.dataset.customerOption = "";
          result.dataset.customerValue = option.value;
          result.textContent = option.textContent.trim();
          result.addEventListener("click", () => selectCustomer(option));
          customerSearchResults.appendChild(result);
        });
        customerSearchStatus.textContent = allMatches.length > matches.length
          ? `Showing the first ${matches.length} of ${allMatches.length} matching customers.`
          : `${matches.length} customer${matches.length === 1 ? "" : "s"} found.`;
        customerSearchResults.hidden = false;
        customerSearch.setAttribute("aria-expanded", "true");
      };

      const selectedCustomer = managerSelect.selectedOptions[0];
      if (selectedCustomer && selectedCustomer.value) customerSearch.value = selectedCustomer.textContent.trim();
      customerSearch.addEventListener("input", () => {
        const selectedOption = managerSelect.selectedOptions[0];
        const retainsSelection = selectedOption && selectedOption.value && customerSearch.value === selectedOption.textContent.trim();
        customerSearch.setCustomValidity(customerSearch.value.trim() && !retainsSelection
          ? "Choose a customer from the suggestions or create a new customer."
          : "");
        customerSearchStatus.textContent = customerSearch.value.trim()
          ? "Searching customers…"
          : "Type a name, business or email to search.";
        renderCustomerResults();
      });
      customerSearch.addEventListener("keydown", (event) => {
        const options = customerSearchResults.querySelectorAll("[data-customer-option]");
        if (event.key === "ArrowDown" && options.length) {
          event.preventDefault();
          setActiveCustomer(activeCustomerIndex + 1);
        } else if (event.key === "ArrowUp" && options.length) {
          event.preventDefault();
          setActiveCustomer(activeCustomerIndex < 0 ? options.length - 1 : activeCustomerIndex - 1);
        } else if (event.key === "Enter" && !customerSearchResults.hidden && options.length) {
          event.preventDefault();
          const index = activeCustomerIndex < 0 ? 0 : activeCustomerIndex;
          selectCustomer(customerOptions.find((option) => option.value === options[index].dataset.customerValue));
        } else if (event.key === "Escape") {
          closeCustomerResults();
        }
      });
      if (createCustomerButton) {
        const createOption = managerSelect.querySelector("option[data-create-new-customer]");
        createCustomerButton.addEventListener("click", () => selectCustomer(createOption));
      }
      doc.addEventListener("click", (event) => {
        if (!customerSearchContainer.contains(event.target)) closeCustomerResults();
      });
    }
    const manager = { name: $("input[data-manager-name]"), phone: $("input[data-manager-phone]"), email: $("input[data-manager-email]") };
    const passenger = { name: $("[data-passenger-name]"), phone: $("[data-passenger-phone]"), email: $("[data-passenger-email]") };
    const payer = { type: $("[data-payer-type]"), name: $("#payerName"), email: $("#payerEmail"), phone: $("#payerPhone") };
    const passengerIsManager = $("[data-passenger-is-manager]");
    const syncHint = $("[data-passenger-sync-hint]");
    const existingCustomerFields = $("[data-existing-customer-fields]");
    const newCustomerFields = $("[data-new-customer-fields]");
    const newCustomerInputs = {
      givenName: $("#newCustomerGivenName"),
      surname: $("#newCustomerSurname"),
      phone: $("#newCustomerPhone"),
      email: $("#newCustomerEmail")
    };
    const existingManager = { name: manager.name.value, phone: manager.phone.value, email: manager.email.value };
    let currentExistingCustomerId = managerSelect.value;
    // Independent passenger values are remembered so unchecking restores what the dispatcher typed.
    const ownPassenger = {
      name: passengerIsManager.checked ? "" : passenger.name.value,
      phone: passengerIsManager.checked ? "" : passenger.phone.value,
      email: passengerIsManager.checked ? "" : passenger.email.value
    };

    const syncPassenger = () => {
      const state = passengerState(
        { name: manager.name.value, phone: manager.phone.value, email: manager.email.value },
        ownPassenger,
        passengerIsManager.checked
      );
      passenger.name.value = state.name;
      passenger.phone.value = state.phone;
      passenger.name.readOnly = state.readOnly;
      passenger.phone.readOnly = state.readOnly;
      passenger.email.value = state.email;
      passenger.email.readOnly = state.readOnly;
      if (syncHint) syncHint.hidden = !state.readOnly;
    };
    passenger.name.addEventListener("input", () => { if (!passengerIsManager.checked) ownPassenger.name = passenger.name.value; });
    passenger.phone.addEventListener("input", () => { if (!passengerIsManager.checked) ownPassenger.phone = passenger.phone.value; });
    passenger.email.addEventListener("input", () => { if (!passengerIsManager.checked) ownPassenger.email = passenger.email.value; });
    [manager.name, manager.phone, manager.email].forEach((input) => input.addEventListener("input", () => {
      existingManager.name = manager.name.value;
      existingManager.phone = manager.phone.value;
      existingManager.email = manager.email.value;
      syncPassenger();
    }));
    passengerIsManager.addEventListener("change", syncPassenger);
    const syncNewCustomerToManager = () => {
      manager.name.value = [newCustomerInputs.givenName.value.trim(), newCustomerInputs.surname.value.trim()].filter(Boolean).join(" ");
      manager.phone.value = newCustomerInputs.phone.value;
      manager.email.value = newCustomerInputs.email.value;
      syncPassenger();
    };
    const syncCustomerMode = () => {
      const option = managerSelect.selectedOptions[0];
      const createNew = Boolean(option && option.hasAttribute("data-create-new-customer"));
      existingCustomerFields.hidden = createNew;
      existingCustomerFields.querySelectorAll("input, select").forEach((input) => { input.disabled = createNew; });
      newCustomerFields.hidden = !createNew;
      newCustomerFields.querySelectorAll("input").forEach((input) => {
        input.disabled = !createNew;
        input.required = createNew && (input.id !== "newCustomerEmail" || publicBooking);
      });
      if (createNew) syncNewCustomerToManager();
      else {
        manager.name.value = existingManager.name;
        manager.phone.value = existingManager.phone;
        manager.email.value = existingManager.email;
        syncPassenger();
      }
    };
    managerSelect.addEventListener("change", () => {
      const option = managerSelect.selectedOptions[0];
      if (customerSearch && option && option.value && customerSearch.value !== option.textContent.trim()) {
        customerSearch.value = option.textContent.trim();
        customerSearch.setCustomValidity("");
      }
      if (option && !option.hasAttribute("data-create-new-customer") && option.value && option.value !== currentExistingCustomerId) {
        manager.name.value = option.dataset.managerName || "";
        manager.phone.value = option.dataset.managerPhone || "";
        manager.email.value = option.dataset.managerEmail || "";
        existingManager.name = manager.name.value;
        existingManager.phone = manager.phone.value;
        existingManager.email = manager.email.value;
        currentExistingCustomerId = option.value;
      } else if (option && !option.hasAttribute("data-create-new-customer") && !option.value) {
        manager.name.value = "";
        manager.phone.value = "";
        manager.email.value = "";
        existingManager.name = "";
        existingManager.phone = "";
        existingManager.email = "";
        currentExistingCustomerId = "";
      }
      syncCustomerMode();
    });
    Object.values(newCustomerInputs).forEach((input) => input.addEventListener("input", syncNewCustomerToManager));
    newCustomerInputs.email.addEventListener("change", scheduleQuote);
    syncCustomerMode();
    syncPassenger();
    const syncPayerFromSelectedContact = () => {
      if (payer.type.value === "other") return;
      const source = payer.type.value === "lead_passenger"
        ? { name: passenger.name.value, email: passenger.email.value, phone: passenger.phone.value }
        : { name: manager.name.value, email: manager.email.value, phone: manager.phone.value };
      payer.name.value = source.name;
      payer.email.value = source.email;
      payer.phone.value = source.phone;
    };
    payer.type.addEventListener("change", syncPayerFromSelectedContact);
    [manager.name, manager.phone, manager.email, passenger.name, passenger.phone, passenger.email]
      .forEach((input) => input.addEventListener("input", syncPayerFromSelectedContact));
    managerSelect.addEventListener("change", syncPayerFromSelectedContact);
    passengerIsManager.addEventListener("change", syncPayerFromSelectedContact);
    Object.values(newCustomerInputs).forEach((input) => input.addEventListener("input", syncPayerFromSelectedContact));
    syncPayerFromSelectedContact();

    const cargoTarget = doc.querySelector("[data-cargo-summary]");
    const updateCargo = () => {
      const counts = {};
      $$("[data-cargo-count]").forEach((select) => { counts[select.name] = Number(select.value) || 0; });
      cargoTarget.textContent = cargoSummary(counts, $("#childSeatRequired").value === "yes", $("#boosterRequired").value === "yes");
    };
    $$("[data-cargo-count], [data-cargo-flag]").forEach((select) => select.addEventListener("change", updateCargo));
    updateCargo();

    const stopElement = (key) => $(`[data-stop="${key}"]`);
    const showKindPanel = (fieldset) => {
      const kind = fieldset.querySelector("[data-stop-kind]").value;
      fieldset.querySelectorAll("[data-stop-panel]").forEach((panel) => { panel.hidden = panel.dataset.stopPanel !== kind; });
      const houseNameNumber = fieldset.querySelector("[data-address-house-name-number]");
      if (houseNameNumber) {
        const isAddress = kind === "address" && !fieldset.hidden;
        houseNameNumber.required = isAddress;
        houseNameNumber.disabled = !isAddress;
      }
    };
    $$("[data-stop]").forEach((fieldset) => {
      fieldset.querySelector("[data-stop-kind]").addEventListener("change", () => showKindPanel(fieldset));
      showKindPanel(fieldset);
      const label = fieldset.querySelector("[data-address-label]");
      const placeId = fieldset.querySelector("[data-address-place-id]");
      label.addEventListener("input", () => {
        placeId.value = "";
        fieldset.querySelector("[data-address-status]").textContent = "Unverified address: select a Google Places suggestion to resolve the route.";
      });
    });

    const viaState = () => ({ via1: !stopElement("via1").hidden, via2: !stopElement("via2").hidden });
    const addViaButton = $("[data-add-via]");
    const setVia = (key, active) => {
      const fieldset = stopElement(key);
      fieldset.hidden = !active;
      fieldset.querySelector("[data-via-active]").value = active ? "yes" : "";
    };
    const copyStop = (from, to) => {
      ["Kind", "AirportId", "PoiId", "Label", "PlaceId", "HouseNameNumber"].forEach((suffix) => {
        form.elements[`${to}${suffix}`].value = form.elements[`${from}${suffix}`].value;
      });
      showKindPanel(stopElement(to));
    };
    const clearStop = (key) => {
      ["Kind", "AirportId", "PoiId", "Label", "PlaceId", "HouseNameNumber"].forEach((suffix) => { form.elements[`${key}${suffix}`].value = ""; });
      showKindPanel(stopElement(key));
    };
    const refreshViaButton = () => { addViaButton.hidden = nextViaToAdd(viaState()) === null; };
    addViaButton.addEventListener("click", () => {
      const key = nextViaToAdd(viaState());
      if (!key) return;
      setVia(key, true);
      refreshViaButton();
      scheduleQuote();
      stopElement(key).querySelector("[data-stop-kind]").focus();
    });
    $$("[data-remove-via]").forEach((button) => button.addEventListener("click", () => {
      const key = button.dataset.removeVia;
      const next = removeVia(viaState(), key);
      if (next.shiftVia2IntoVia1) {
        copyStop("via2", "via1");
        clearStop("via2");
      } else {
        clearStop(key);
      }
      setVia("via1", next.via1);
      setVia("via2", next.via2);
      refreshViaButton();
      updatePoiFeeOptions();
      scheduleQuote();
    }));
    refreshViaButton();

    const updatePoiFeeOptions = () => {
      const selected = activeStopKeys(viaState())
        .filter((key) => form.elements[`${key}Kind`].value === "poi")
        .map((key) => form.elements[`${key}PoiId`].value)
        .filter(Boolean);
      $$("[data-poi-fee-option]").forEach((option) => {
        const visible = selected.includes(option.dataset.poiId);
        option.hidden = !visible;
        if (!visible) option.querySelector("input").checked = false;
      });
    };
    $$("[data-stop-kind], [data-poi-select]").forEach((select) => select.addEventListener("change", updatePoiFeeOptions));
    updatePoiFeeOptions();

    const quotedStatus = $("[data-quoted-status]");
    const quotedTotal = $("[data-quoted-total]");
    const quoteFingerprint = $("[data-quote-fingerprint]");
    const priceContainer = $("[data-price-container]");
    const quoteStatus = $("[data-quote-status]");
    const ack = $("[data-unresolved-ack]");
    const ackInput = $("#saveWithUnresolvedPrice");
    const summary = {
      root: doc.querySelector("[data-route-summary]"),
      distance: doc.querySelector("[data-route-distance]"),
      duration: doc.querySelector("[data-route-duration]"),
      charges: doc.querySelector("[data-route-charges]"),
      message: doc.querySelector("[data-route-message]"),
      stops: doc.querySelector("[data-route-stops]")
    };
    const map = createMapController(doc);

    const renderQuote = (result) => {
      const route = result ? result.route : null;
      const text = routeSummary(route);
      summary.root.dataset.routeStatus = route ? route.status : "pending";
      summary.distance.textContent = text.distance;
      summary.duration.textContent = text.duration;
      summary.charges.textContent = text.charges;
      summary.message.textContent = text.message;
      summary.stops.innerHTML = result ? stopListHtml(result.stops) : "";
      priceContainer.innerHTML = priceBreakdownHtml(
        result ? result.price : null,
        publicBooking,
        result ? result.returnPrice : null,
        result ? result.status : null,
        result ? result.total : null
      );
      quotedStatus.value = result ? (result.status || result.price.status) : "";
      const quotedAmount = result ? (result.total !== undefined ? result.total : result.price.total) : null;
      quotedTotal.value = quotedAmount || "";
      quoteFingerprint.value = result ? result.fingerprint : "";
      const incomplete = Boolean(result && result.price.status === "incomplete");
      ack.hidden = !incomplete;
      if (!incomplete) ackInput.checked = false;
      map.render(result);
    };

    const journeyReady = () => ["pickup", "dropoff"].every((key) => form.elements[`${key}Kind`].value)
      && form.elements.serviceDate.value && form.elements.serviceTime.value && form.elements.vehicleClassKey.value;

    let timer = null;
    let sequence = 0;
    function scheduleQuote() {
      clearTimeout(timer);
      sequence += 1;
      // Any edit invalidates the quote the dispatcher saw until the server recalculates it.
      quotedStatus.value = "";
      quotedTotal.value = "";
      quoteFingerprint.value = "";
      ackInput.checked = false;
      timer = setTimeout(requestQuote, 350);
    }
    function requestQuote() {
      if (!journeyReady()) {
        quoteStatus.textContent = form.elements.vehicleClassKey.value
          ? ""
          : "Select a vehicle category to calculate the price.";
        renderQuote(null);
        return;
      }
      const current = ++sequence;
      quoteStatus.textContent = "Calculating price…";
      fetch(form.dataset.quoteEndpoint || "/bookings/quote", {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(new FormData(form)).toString()
      }).then((response) => response.json().then((body) => ({ ok: response.ok, body }))).then(({ ok, body }) => {
        if (current !== sequence) return;
        if (!ok || !body.ok) {
          renderQuote(null);
          const messages = (body && body.errors ? body.errors : []).map((error) => error.message);
          quoteStatus.textContent = messages.length ? `Price not calculated: ${messages.join(" ")}` : "Price not calculated.";
          return;
        }
        quoteStatus.textContent = "";
        renderQuote(body);
      }).catch(() => {
        if (current !== sequence) return;
        renderQuote(null);
        quoteStatus.textContent = "Price could not be calculated. Saving will recalculate it on the server.";
      });
    }
    const copyStopFields = (from, to) => {
      const kind = to.querySelector("[data-stop-kind]");
      kind.value = from.querySelector("[data-stop-kind]").value;
      to.querySelector('select[name$="AirportId"]').value = from.querySelector('select[name$="AirportId"]').value;
      to.querySelector('select[name$="PoiId"]').value = from.querySelector('select[name$="PoiId"]').value;
      to.querySelector("[data-address-label]").value = from.querySelector("[data-address-label]").value;
      to.querySelector("[data-address-place-id]").value = from.querySelector("[data-address-place-id]").value;
      to.querySelector("[data-address-house-name-number]").value = from.querySelector("[data-address-house-name-number]").value;
      const placeId = from.querySelector("[data-address-place-id]").value;
      const status = to.querySelector("[data-address-status]");
      if (status) {
        status.textContent = kind.value === "address" && to.querySelector("[data-address-label]").value
          ? (placeId
            ? "Copied from the outbound journey. The Google Place is reused; coordinates are verified on the server."
            : "Copied from the outbound journey without a verified Google Place. Search and select the address to verify it.")
          : status.textContent;
      }
      kind.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const reverseAddressButton = $("[data-reverse-address]");
    if (reverseAddressButton) {
      reverseAddressButton.addEventListener("click", () => {
        const outboundPickup = stopElement("pickup");
        const outboundDropoff = stopElement("dropoff");
        copyStopFields(outboundDropoff, stopElement("returnPickup"));
        copyStopFields(outboundPickup, stopElement("returnDropoff"));
        $("#returnFlightNumber").value = $("#dropoffFlightNumber").value;
        $("#returnDropoffFlightNumber").value = $("#flightNumber").value;
        scheduleQuote();
      });
    }
    form.addEventListener("change", (event) => { if (event.target.matches("[data-quote-input]")) scheduleQuote(); });
    form.addEventListener("input", (event) => { if (event.target.matches("input[data-quote-input]")) scheduleQuote(); });

    wireAddressAutocomplete(form, scheduleQuote);
    requestQuote();
  }

  function wireAddressAutocomplete(form, onSelect) {
    const mapRoot = form.ownerDocument.querySelector("[data-booking-map]");
    const key = mapRoot ? mapRoot.dataset.mapsBrowserKey : "";
    const maps = typeof window !== "undefined" ? window.RideMatrixMaps : null;
    if (!key || !maps || typeof maps.load !== "function") return;
    maps.load(key, [], { libraries: ["places"] }).then(() => window.google.maps.importLibrary("places")).then((places) => {
      if (!places || typeof places.PlaceAutocompleteElement !== "function") return;
      form.querySelectorAll("[data-stop]").forEach((fieldset) => {
        const host = fieldset.querySelector("[data-address-autocomplete-host]");
        const label = fieldset.querySelector("[data-address-label]");
        const houseNameNumber = fieldset.querySelector("[data-address-house-name-number]");
        const placeId = fieldset.querySelector("[data-address-place-id]");
        const status = fieldset.querySelector("[data-address-status]");
        const autocomplete = new places.PlaceAutocompleteElement({ includedRegionCodes: ["gb"] });
        autocomplete.setAttribute("aria-label", `Search Google Places for the ${fieldset.querySelector("legend").textContent.trim()} address`);
        host.appendChild(autocomplete);
        autocomplete.addEventListener("gmp-select", (event) => {
          const prediction = event && (event.placePrediction || (event.detail && event.detail.placePrediction));
          if (!prediction || typeof prediction.toPlace !== "function") return;
          const place = prediction.toPlace();
          Promise.resolve(place.fetchFields({ fields: ["id", "displayName", "formattedAddress", "location", "addressComponents"] })).then(() => {
            if (!place.id) return;
            label.value = place.formattedAddress || (place.displayName && place.displayName.text) || place.displayName || "";
            const components = Array.isArray(place.addressComponents) ? place.addressComponents : [];
            houseNameNumber.value = ["subpremise", "premise", "street_number"]
              .map((type) => components.find((component) => Array.isArray(component.types) && component.types.includes(type))?.longText)
              .filter((value, index, values) => typeof value === "string" && value.trim() && values.findIndex((other) => typeof other === "string" && other.trim().toLocaleLowerCase("en-GB") === value.trim().toLocaleLowerCase("en-GB")) === index)
              .join(", ");
            placeId.value = place.id;
            status.textContent = "Google Place selected. Coordinates and postcode are verified on the server; enter the house name or number if not supplied.";
            onSelect();
          }).catch(() => { status.textContent = "The selected Google Place could not be loaded. Choose another result."; });
        });
      });
    }).catch(() => {});
  }

  function createMapController(doc) {
    const root = doc.querySelector("[data-booking-map]");
    const canvas = doc.querySelector("[data-booking-map-canvas]");
    const unavailable = doc.querySelector("[data-booking-map-unavailable]");
    const key = root ? root.dataset.mapsBrowserKey : "";
    let mapPromise = null;
    let overlays = [];
    const showUnavailable = (message) => {
      if (canvas) canvas.hidden = true;
      if (unavailable) {
        unavailable.hidden = false;
        if (message) unavailable.textContent = message;
      }
    };
    const getMap = () => {
      if (!key || typeof window === "undefined" || !window.RideMatrixMaps) return Promise.resolve(null);
      if (!mapPromise) {
        mapPromise = window.RideMatrixMaps.load(key, [], { libraries: [] })
          .then(() => window.google.maps.importLibrary("maps"))
          .then((library) => new library.Map(canvas, {
            center: { lat: 51.5074, lng: -0.1278 },
            zoom: 9,
            mapId: root.dataset.mapsMapId || undefined,
            streetViewControl: false
          }))
          .catch(() => {
            showUnavailable("Map unavailable: Google Maps could not be loaded. The ordered stops are listed below.");
            return null;
          });
      }
      return mapPromise;
    };
    const render = (result) => {
      getMap().then((map) => {
        if (!map) return;
        overlays.forEach((overlay) => overlay.setMap(null));
        overlays = [];
        if (!result) return;
        const bounds = new window.google.maps.LatLngBounds();
        result.stops.forEach((stop, index) => {
          if (stop.latitude === null || stop.longitude === null) return;
          const position = { lat: Number(stop.latitude), lng: Number(stop.longitude) };
          overlays.push(new window.google.maps.Marker({ map, position, label: String(index + 1), title: stop.label }));
          bounds.extend(position);
        });
        if (result.route && result.route.status === "resolved" && result.route.path.length) {
          const path = result.route.path.map(([lat, lng]) => ({ lat, lng }));
          overlays.push(new window.google.maps.Polyline({ map, path, strokeColor: "#1d4ed8", strokeWeight: 4 }));
          path.forEach((point) => bounds.extend(point));
        }
        if (!bounds.isEmpty()) map.fitBounds(bounds);
      });
    };
    return { render };
  }

  return {
    cargoSummary,
    passengerState,
    formatDuration,
    activeStopKeys,
    nextViaToAdd,
    removeVia,
    routeSummary,
    priceBreakdownHtml,
    init
  };
});
