'use strict';

/**
 * (29.11.2026) Datenschutz: automatische Loeschung nach Ende eines Events.
 * PRIVACY_RETENTION_DAYS (Standard 90) Tage nach dem Enddatum eines Events werden
 *  - die Ergebnisse jeder Wettfahrt dauerhaft gespeichert (Rang, Segelnummer, Steuermann, Klasse, Zeiten - bleiben oeffentlich),
 *  - alle Tracker des Events samt GPS-Spuren geloescht,
 *  - die Anmeldungen mit Mail-Adressen entfernt.
 * Boote und Wettfahrten ohne Event sind nicht betroffen (Entscheidung der Wettfahrtleitung: von Hand aufraeumen).
 * Laeuft beim Start und danach stuendlich (server/index.js); was gemacht wurde, steht im Log.
 */

const regatta = require('./regatta');
const signup = require('./signup');

function runRetention(now = Date.now(), log = console.log) {
  const done = [];
  for (const ev of regatta.state.events) {
    const at = regatta.purgeAt(ev);
    if (ev.purgedAt || at == null || now < at) continue;
    const trackers = regatta.purgeEvent(ev.id, now);
    const signups = signup.forgetEvent(ev.id);
    log(`[datenschutz] Event "${ev.name}" (Ende ${ev.endDate}): ${trackers.length} Tracker samt Spuren und ${signups} Anmeldungen geloescht, Ergebnisse gespeichert`);
    done.push({ eventId: ev.id, trackers: trackers.length, signups });
  }
  return done;
}

module.exports = { runRetention };
