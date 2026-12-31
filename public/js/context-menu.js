(function () {
  var menus = function () { return Array.prototype.slice.call(document.querySelectorAll("[data-context-menu]")); };

  document.addEventListener("click", function (event) {
    menus().forEach(function (menu) {
      if (menu.open && !menu.contains(event.target)) menu.open = false;
    });
  });

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    menus().forEach(function (menu) {
      if (!menu.open) return;
      menu.open = false;
      var toggle = menu.querySelector("summary");
      if (toggle) toggle.focus();
    });
  });
})();
