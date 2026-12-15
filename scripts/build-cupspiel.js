'use strict';
/**
 * Erzeugt eine eigenstaendige Fassung des Cup-Segelspiels (eine HTML-Datei ohne Server), z. B. zum Weitergeben oder als Vorschau:
 *   node scripts/build-cupspiel.js /tmp/cupspiel.html
 * Inhalt: public/cupspiel.html mit eingebetteter Cup-Logik (server/timing.js, course.js, cup.js) und public/js/cupspiel.js.
 */
const fs = require('fs');
const path = require('path');
const { cupLogicBundle } = require('../server/browserbundle');

const out = process.argv[2];
if (!out) { console.error('Ziel-Datei angeben: node scripts/build-cupspiel.js <datei.html>'); process.exit(1); }
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'cupspiel.html'), 'utf8');
const game = fs.readFileSync(path.join(root, 'public', 'js', 'cupspiel.js'), 'utf8');
const inline = (src) => `<script>\n${src.replace(/<\/script/gi, '<\\/script')}\n</script>`;
const result = html
  .replace('<script src="js/cuplogic.js"></script>', () => inline(cupLogicBundle()))
  .replace('<script src="js/cupspiel.js"></script>', () => inline(game));
if (result.includes('src="js/')) { console.error('Skript-Einbindung nicht gefunden'); process.exit(1); }
fs.writeFileSync(out, result);
console.log(`${out} geschrieben (${Math.round(result.length / 1024)} KB)`);
