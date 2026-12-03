'use strict';
/**
 * Feste Liste von Regionen (Seen, Meere, Segelreviere) als Tags fuer Kurse. Kuratiert, NICHT vollstaendig: es sind bekannte Segelreviere,
 * keine Liste aller Seen Europas. Die Wettfahrtleitung kann weitere Tags ergaenzen (state.customRegions), damit Schreibweisen einheitlich bleiben.
 * Format: [id, Name, Land (ISO)]; id = stabiler Kleinbuchstaben-Schluessel.
 */
const RAW = [
  // Schweiz
  ['bodensee', 'Bodensee', 'CH/DE/AT'], ['zuerichsee', 'Zürichsee', 'CH'], ['genfersee', 'Genfersee (Lac Léman)', 'CH/FR'],
  ['neuenburgersee', 'Neuenburgersee', 'CH'], ['murtensee', 'Murtensee', 'CH'], ['bielersee', 'Bielersee', 'CH'],
  ['thunersee', 'Thunersee', 'CH'], ['brienzersee', 'Brienzersee', 'CH'], ['vierwaldstaettersee', 'Vierwaldstättersee', 'CH'],
  ['zugersee', 'Zugersee', 'CH'], ['aegerisee', 'Ägerisee', 'CH'], ['sempachersee', 'Sempachersee', 'CH'],
  ['baldeggersee', 'Baldeggersee', 'CH'], ['hallwilersee', 'Hallwilersee', 'CH'], ['greifensee', 'Greifensee', 'CH'],
  ['pfaeffikersee', 'Pfäffikersee', 'CH'], ['walensee', 'Walensee', 'CH'], ['sihlsee', 'Sihlsee', 'CH'],
  ['lago-maggiore', 'Lago Maggiore', 'CH/IT'], ['lago-di-lugano', 'Luganersee', 'CH/IT'], ['silsersee', 'Silsersee', 'CH'],
  ['silvaplanersee', 'Silvaplanersee', 'CH'], ['lac-de-joux', 'Lac de Joux', 'CH'], ['lac-de-la-gruyere', 'Greyerzersee', 'CH'],
  ['wohlensee', 'Wohlensee', 'CH'], ['lungernsee', 'Lungernsee', 'CH'],
  // Deutschland
  ['chiemsee', 'Chiemsee', 'DE'], ['starnberger-see', 'Starnberger See', 'DE'], ['ammersee', 'Ammersee', 'DE'],
  ['tegernsee', 'Tegernsee', 'DE'], ['schliersee', 'Schliersee', 'DE'], ['walchensee', 'Walchensee', 'DE'],
  ['kochelsee', 'Kochelsee', 'DE'], ['koenigssee', 'Königssee', 'DE'], ['waginger-see', 'Waginger See', 'DE'],
  ['staffelsee', 'Staffelsee', 'DE'], ['forggensee', 'Forggensee', 'DE'], ['woerthsee', 'Wörthsee', 'DE'],
  ['pilsensee', 'Pilsensee', 'DE'], ['mueritz', 'Müritz', 'DE'], ['schweriner-see', 'Schweriner See', 'DE'],
  ['steinhuder-meer', 'Steinhuder Meer', 'DE'], ['wannsee', 'Wannsee / Berliner Seen', 'DE'], ['mueggelsee', 'Berlin Müggelsee', 'DE'],
  ['edersee', 'Edersee', 'DE'], ['moehnesee', 'Möhnesee', 'DE'], ['baldeneysee', 'Baldeneysee', 'DE'],
  ['dummer', 'Dümmer See', 'DE'], ['selenter-see', 'Selenter See', 'DE'], ['ploener-see', 'Großer Plöner See', 'DE'],
  ['kellersee', 'Kellersee', 'DE'], ['ratzeburger-see', 'Ratzeburger See', 'DE'], ['scharmuetzelsee', 'Scharmützelsee', 'DE'],
  ['altmuehlsee', 'Altmühlsee', 'DE'], ['brombachsee', 'Großer Brombachsee', 'DE'], ['rursee', 'Rursee', 'DE'],
  ['sorpesee', 'Sorpesee', 'DE'], ['biggesee', 'Biggesee', 'DE'], ['hennesee', 'Hennesee', 'DE'], ['schluchsee', 'Schluchsee', 'DE'],
  ['titisee', 'Titisee', 'DE'], ['zwischenahner-meer', 'Zwischenahner Meer', 'DE'],
  // Oesterreich
  ['attersee', 'Attersee', 'AT'], ['wolfgangsee', 'Wolfgangsee', 'AT'], ['mondsee', 'Mondsee', 'AT'], ['traunsee', 'Traunsee', 'AT'],
  ['woerthersee', 'Wörthersee', 'AT'], ['millstaetter-see', 'Millstätter See', 'AT'], ['ossiacher-see', 'Ossiacher See', 'AT'],
  ['faaker-see', 'Faaker See', 'AT'], ['neusiedlersee', 'Neusiedler See', 'AT/HU'], ['achensee', 'Achensee', 'AT'],
  ['zeller-see', 'Zeller See', 'AT'], ['irrsee', 'Irrsee', 'AT'],
  // Frankreich
  ['lac-annecy', 'Lac d’Annecy', 'FR'], ['lac-du-bourget', 'Lac du Bourget', 'FR'], ['lac-serre-poncon', 'Lac de Serre-Ponçon', 'FR'],
  ['lac-de-vassiviere', 'Lac de Vassivière', 'FR'], ['lac-de-der', 'Lac du Der', 'FR'], ['lac-de-sainte-croix', 'Lac de Sainte-Croix', 'FR'],
  ['etang-de-berre', 'Étang de Berre', 'FR'], ['la-rochelle', 'La Rochelle / Atlantik', 'FR'], ['marseille', 'Marseille / Rade', 'FR'],
  ['hyeres', 'Hyères / Côte d’Azur', 'FR'], ['bretagne', 'Bretagne', 'FR'],
  // Italien
  ['lago-di-garda', 'Gardasee', 'IT'], ['lago-di-como', 'Comer See', 'IT'], ['lago-d-iseo', 'Iseosee', 'IT'], ['lago-d-orta', 'Ortasee', 'IT'],
  ['lago-di-bolsena', 'Lago di Bolsena', 'IT'], ['lago-trasimeno', 'Trasimenischer See', 'IT'], ['lago-di-caldonazzo', 'Lago di Caldonazzo', 'IT'],
  ['lago-di-levico', 'Lago di Levico', 'IT'], ['lago-d-idro', 'Idrosee', 'IT'], ['lago-di-varese', 'Lago di Varese', 'IT'],
  ['golfo-di-trieste', 'Golf von Triest', 'IT'], ['sardinien', 'Sardinien', 'IT'], ['sizilien', 'Sizilien', 'IT'],
  ['ligurien', 'Ligurien', 'IT'], ['toskana', 'Toskana / Tyrrhenisches Meer', 'IT'], ['adria-nord', 'Adria Nord (Italien)', 'IT'],
  // Nord-/Ostsee, Niederlande, Daenemark, Skandinavien
  ['ostsee', 'Ostsee', 'DE/DK/PL/SE'], ['kieler-foerde', 'Kieler Förde', 'DE'], ['luebecker-bucht', 'Lübecker Bucht', 'DE'],
  ['flensburger-foerde', 'Flensburger Förde', 'DE/DK'], ['nordsee', 'Nordsee', 'DE/NL/DK'], ['jadebusen', 'Jadebusen', 'DE'],
  ['elbe', 'Elbe / Hamburg', 'DE'], ['ijsselmeer', 'IJsselmeer', 'NL'], ['markermeer', 'Markermeer', 'NL'], ['veerse-meer', 'Veerse Meer', 'NL'],
  ['grevelingen', 'Grevelingen', 'NL'], ['haringvliet', 'Haringvliet', 'NL'], ['wattenmeer', 'Wattenmeer', 'DE/NL/DK'],
  ['limfjord', 'Limfjord', 'DK'], ['aarhus-bucht', 'Aarhus Bucht', 'DK'], ['oeresund', 'Öresund', 'DK/SE'],
  ['vaenern', 'Vänern', 'SE'], ['vaettern', 'Vättern', 'SE'], ['maelaren', 'Mälaren', 'SE'], ['stockholm-schaeren', 'Stockholmer Schären', 'SE'],
  ['goeteborg', 'Göteborg / Westküste', 'SE'], ['oslofjord', 'Oslofjord', 'NO'], ['saimaa', 'Saimaa', 'FI'], ['helsinki', 'Helsinki / Finnischer Meerbusen', 'FI'],
  ['danzig', 'Danziger Bucht', 'PL'], ['mazury', 'Masurische Seen', 'PL'],
  // UK, Irland
  ['solent', 'Solent', 'GB'], ['clyde', 'Firth of Clyde', 'GB'], ['windermere', 'Windermere', 'GB'], ['rutland-water', 'Rutland Water', 'GB'],
  ['dublin-bay', 'Dublin Bay', 'IE'], ['lough-derg', 'Lough Derg', 'IE'],
  // Mittelmeer / Adria / Aegaeis / Iberien
  ['kvarner', 'Kvarner (Kroatien)', 'HR'], ['dalmatien', 'Dalmatien (Kroatien)', 'HR'], ['istrien', 'Istrien (Kroatien)', 'HR'],
  ['slowenische-adria', 'Slowenische Adria', 'SI'], ['montenegro', 'Bucht von Kotor', 'ME'], ['ionisches-meer', 'Ionisches Meer (Griechenland)', 'GR'],
  ['saronischer-golf', 'Saronischer Golf (Athen)', 'GR'], ['kykladen', 'Kykladen', 'GR'], ['malta', 'Malta', 'MT'],
  ['mallorca', 'Mallorca / Balearen', 'ES'], ['barcelona', 'Barcelona / Costa Brava', 'ES'], ['valencia', 'Valencia', 'ES'],
  ['andalusien', 'Andalusien / Cádiz', 'ES'], ['lissabon', 'Lissabon / Cascais', 'PT'], ['algarve', 'Algarve', 'PT'],
  // Osteuropa
  ['balaton', 'Balaton (Plattensee)', 'HU'], ['velencei', 'Velencer See', 'HU'], ['lipno', 'Lipno', 'CZ'], ['orlik', 'Orlík', 'CZ'],
  ['bled', 'Bleder See', 'SI'], ['ohridsee', 'Ohridsee', 'MK/AL'], ['skutarisee', 'Skutarisee', 'ME/AL'],
  // Sonstiges
  ['sonstiges', 'Anderes Gewässer', '']
];

const REGIONS = RAW.map(([id, name, country]) => ({ id, name, country }));
const IDS = new Set(REGIONS.map((r) => r.id));
module.exports = { REGIONS, IDS };
