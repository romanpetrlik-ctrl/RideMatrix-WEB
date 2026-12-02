(function () {
  "use strict";

  var dialog = document.querySelector("[data-calendar-dialog]");
  if (!dialog || typeof dialog.showModal !== "function") return;

  var reference = dialog.querySelector("[data-dialog-reference]");
  var dateTime = dialog.querySelector("[data-dialog-datetime]");
  var pickup = dialog.querySelector("[data-dialog-pickup]");
  var dropoff = dialog.querySelector("[data-dialog-dropoff]");
  var status = dialog.querySelector("[data-dialog-status]");
  var liveRow = dialog.querySelector("[data-dialog-live-row]");
  var liveStatus = dialog.querySelector("[data-dialog-live-status]");
  var driverRow = dialog.querySelector("[data-dialog-driver-row]");
  var driver = dialog.querySelector("[data-dialog-driver]");
  var openLink = dialog.querySelector("[data-dialog-open]");

  document.querySelectorAll("[data-booking-id]").forEach(function (eventButton) {
    eventButton.addEventListener("click", function () {
      reference.textContent = eventButton.dataset.reference || "";
      dateTime.textContent = [eventButton.dataset.serviceDate, eventButton.dataset.serviceTime, "Europe/London"].filter(Boolean).join(" · ");
      pickup.textContent = eventButton.dataset.pickup || "";
      dropoff.textContent = eventButton.dataset.dropoff || "";
      status.textContent = eventButton.dataset.statusLabel || eventButton.dataset.status || "";
      liveStatus.textContent = eventButton.dataset.liveStatus || "Not set";
      if (liveRow) liveRow.hidden = !eventButton.dataset.liveStatus;
      if (driverRow) {
        driver.textContent = eventButton.dataset.driverName || "Not assigned";
        driverRow.hidden = false;
      }
      openLink.href = eventButton.dataset.eventHref || "#";
      openLink.textContent = eventButton.dataset.eventHref === "/driver" ? "Open driver workspace" : "Open booking";
      dialog.showModal();
    });
  });

  dialog.querySelector("[data-dialog-close]").addEventListener("click", function () {
    dialog.close();
  });
  dialog.addEventListener("click", function (event) {
    if (event.target === dialog) dialog.close();
  });
})();
