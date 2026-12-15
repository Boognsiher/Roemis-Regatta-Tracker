'use strict';

/**
 * Cup-Logik fuer den Browser (Segelspiel public/cupspiel.html): dieselben Dateien wie auf dem Server (timing.js, course.js, cup.js),
 * in eine kleine CommonJS-Huelle verpackt. So testet das Spiel genau die Erkennung, die auch die Cup-Rangliste rechnet - keine Kopie.
 * Ergebnis: window.CupLogic = { cup, timing, course }.
 */
const fs = require('fs');
const path = require('path');

const FILES = { './timing': 'timing.js', './course': 'course.js', './cup': 'cup.js' };
let cached = null;

function cupLogicBundle() {
  if (cached) return cached;
  const defs = Object.entries(FILES).map(([name, file]) => {
    const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
    return `${JSON.stringify(name)}: function (module, exports, require) {\n${src}\n}`;
  });
  cached = `/* Erzeugt aus server/timing.js, server/course.js, server/cup.js (server/browserbundle.js) */
(function () {
  var defs = {${defs.join(',\n')}};
  var cache = {};
  function req(name) {
    if (cache[name]) return cache[name].exports;
    if (!defs[name]) throw new Error('Modul fehlt: ' + name);
    var module = { exports: {} };
    cache[name] = module;
    defs[name](module, module.exports, req);
    return module.exports;
  }
  window.CupLogic = { cup: req('./cup'), timing: req('./timing'), course: req('./course') };
})();
`;
  return cached;
}

module.exports = { cupLogicBundle };
