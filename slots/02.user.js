// ==UserScript==
// @name         Slot Test Beta
// @namespace    https://github.com/AvenirDessin/userscripts
// @version      1
// @description  Test fill of slot 02: adds a new grant and connect domain.
// @match        https://example.com/*
// @updateURL    https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots/02.user.js
// @downloadURL  https://raw.githubusercontent.com/AvenirDessin/userscripts/main/slots/02.user.js
// @grant        GM_xmlhttpRequest
// @connect      api.github.com
// ==/UserScript==

(function () {
  const m = document.createElement('p');
  m.id = 'slot02-marker';
  m.textContent = 'SLOT02 v1 active, request pending';
  document.body.prepend(m);
  GM_xmlhttpRequest({
    method: 'GET',
    url: 'https://api.github.com/zen',
    onload: r => { m.textContent = 'SLOT02 v1 active, request ' + r.status; },
    onerror: () => { m.textContent = 'SLOT02 v1 active, request failed'; },
  });
})();
