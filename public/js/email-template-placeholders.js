(function () {
  "use strict";

  var form = document.querySelector("[data-email-template-form]");
  if (!form) return;
  var subject = form.querySelector("#subjectTemplate");
  var body = form.querySelector("#bodyTemplate");
  var status = document.querySelector("[data-placeholder-status]");
  var lastField = body;
  var touched = false;
  [subject, body].forEach(function (field) {
    if (field) field.addEventListener("focus", function () { lastField = field; touched = true; });
  });

  function fallbackCopy(text) {
    var helper = document.createElement("textarea");
    helper.value = text;
    helper.setAttribute("readonly", "");
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.appendChild(helper);
    helper.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (error) { ok = false; }
    document.body.removeChild(helper);
    return ok ? Promise.resolve() : Promise.reject(new Error("copy failed"));
  }

  function copy(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { return fallbackCopy(text); });
    }
    return fallbackCopy(text);
  }

  function insertAtCursor(field, text) {
    if (!field) return false;
    var start = field.selectionStart == null ? field.value.length : field.selectionStart;
    var end = field.selectionEnd == null ? start : field.selectionEnd;
    var next = field.value.slice(0, start) + text + field.value.slice(end);
    if (field.maxLength > 0 && next.length > field.maxLength) return false;
    field.value = next;
    var caret = start + text.length;
    field.setSelectionRange(caret, caret);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }

  function flash(button, message) {
    var label = button.getAttribute("data-label") || button.textContent;
    button.setAttribute("data-label", label);
    button.classList.add("email-placeholder--copied");
    button.textContent = message;
    if (status) status.textContent = message + " " + (button.getAttribute("data-placeholder") || "");
    window.clearTimeout(button._placeholderTimer);
    button._placeholderTimer = window.setTimeout(function () {
      button.classList.remove("email-placeholder--copied");
      button.textContent = label;
    }, 1200);
  }

  document.querySelectorAll("[data-placeholder]").forEach(function (button) {
    button.addEventListener("click", function () {
      var text = button.getAttribute("data-placeholder") || "";
      var inserted = touched ? insertAtCursor(lastField, text) : false;
      copy(text).then(function () {
        flash(button, inserted ? "Copied & inserted" : "Copied");
      }, function () {
        flash(button, inserted ? "Inserted" : "Copy failed");
      });
    });
  });
})();
