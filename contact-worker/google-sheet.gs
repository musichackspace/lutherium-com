/* Le Clos des Clefs — inscriptions au stage de judo -> Google Sheet.

   A coller dans la feuille : Extensions > Apps Script, remplacer tout le code,
   mettre le meme secret que le Worker (wrangler secret put SHEET_SECRET),
   puis Deployer > Nouveau deploiement > Application web,
   « Executer en tant que : moi », « Qui a acces : tout le monde ».
   L'URL du deploiement va dans le Worker : wrangler secret put SHEET_URL.

   Le Worker envoie { secret, headers, row } ; on ajoute une ligne a l'onglet
   « Inscriptions » (cree, avec la ligne d'en-tetes, s'il n'existe pas). */

const SECRET = "REMPLACER_PAR_LE_SECRET";
const TAB = "Inscriptions";

function doPost(e) {
  let data;
  try { data = JSON.parse(e.postData.contents); } catch (err) { return reply({ ok: false, error: "json" }); }
  if (!data || data.secret !== SECRET) return reply({ ok: false, error: "secret" });
  if (!Array.isArray(data.row)) return reply({ ok: false, error: "row" });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const book = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = book.getSheetByName(TAB) || book.insertSheet(TAB);
    if (sheet.getLastRow() === 0 && Array.isArray(data.headers)) {
      sheet.appendRow(data.headers);
      sheet.getRange(1, 1, 1, data.headers.length).setFontWeight("bold");
      sheet.setFrozenRows(1);
    }
    /* Une valeur qui commence par = + - @ serait lue comme une formule : on la neutralise. */
    sheet.appendRow(data.row.map(v => /^[=+\-@]/.test(String(v)) ? "'" + v : v));
  } finally {
    lock.releaseLock();
  }
  return reply({ ok: true });
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
