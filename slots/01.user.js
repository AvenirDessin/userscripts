// ==UserScript==
// @name         Slot Test Alpha
// @namespace    https://github.com/AvenirDessin/userscripts
// @version      1
// @description  Test fill of slot 01: renames the slot and marks example.com.
// @match        https://example.com/*
// @updateURL    https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots/01.user.js
// @downloadURL  https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots/01.user.js
// @grant        none
// ==/UserScript==

(function () {
  const m = document.createElement('p');
  m.id = 'slot01-marker';
  m.textContent = 'SLOT01 v1 active';
  document.body.prepend(m);
})();
