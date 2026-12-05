/**
 * ALMA - calendari iCal (Booking, Airbnb e altri portali)
 *
 * Cosa fa:
 *  - PUBBLICA un calendario .ics per ogni camera: i portali lo leggono e bloccano le date.
 *  - LEGGE i calendari .ics dei portali e li passa all'app, che crea le prenotazioni corrispondenti.
 *
 * Installazione (una volta sola):
 * 1) Apri script.google.com > Nuovo progetto, incolla questo codice.
 * 2) Cambia TOKEN qui sotto con un codice lungo e segreto a tua scelta.
 * 3) Esegui una volta la funzione "autorizza" e accetta le autorizzazioni (Drive e connessioni esterne).
 * 4) Distribuisci > Nuova distribuzione > App web
 *      Esegui come: Me
 *      Chi ha accesso: Chiunque
 *    Copia l'indirizzo che finisce con /exec.
 * 5) Nell'app ALMA: Gestore > Calendari iCal > Collegamento: incolla indirizzo e codice (TOKEN).
 *
 * Se modifichi il codice: Distribuisci > Gestisci distribuzioni > matita > Nuova versione.
 */

const TOKEN = "scrivi-qui-un-codice-lungo-e-segreto";
const FUSO = "Europe/Rome";
const FILE = "alma-ical-dati.json"; // creato su Google Drive

function autorizza() {
  DriveApp.getFilesByName(FILE);
  UrlFetchApp.fetch("https://www.google.com", { muteHttpExceptions: true });
}

/* ---------- archivio ---------- */
function dati_() {
  const it = DriveApp.getFilesByName(FILE);
  if (!it.hasNext()) return { pren: [], imp: {}, ts: "" };
  try { return JSON.parse(it.next().getBlob().getDataAsString()); }
  catch (e) { return { pren: [], imp: {}, ts: "" }; }
}
function salva_(d) {
  const s = JSON.stringify(d), it = DriveApp.getFilesByName(FILE);
  if (it.hasNext()) it.next().setContent(s); else DriveApp.createFile(FILE, s, "application/json");
}
const json_ = o => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
const fmtGiorno_ = d => Utilities.formatDate(d, FUSO, "yyyy-MM-dd");

/* ---------- l'app invia prenotazioni e calendari da leggere ---------- */
function doPost(e) {
  try {
    const b = JSON.parse(e.postData.contents);
    if (b.token !== TOKEN) return ContentService.createTextOutput("non autorizzato");
    salva_({ pren: b.pren || [], imp: b.imp || {}, ts: new Date().toISOString() });
    return ContentService.createTextOutput("ok");
  } catch (err) { return ContentService.createTextOutput("errore"); }
}

/* ---------- feed .ics e lettura calendari dei portali ---------- */
function doGet(e) {
  const p = e.parameter || {};
  if (p.tok !== TOKEN) return ContentService.createTextOutput("non autorizzato");
  const d = dati_();

  if (p.action === "feed") {
    const ora = Utilities.formatDate(new Date(), "UTC", "yyyyMMdd'T'HHmmss'Z'");
    return ContentService.createTextOutput(creaIcs_(d.pren || [], p.room || "", p.excl || "", ora))
      .setMimeType(ContentService.MimeType.ICAL);
  }

  if (p.action === "import") {
    const eventi = [], errori = [];
    Object.keys(d.imp || {}).forEach(room => {
      (d.imp[room] || []).forEach(c => {
        try {
          const url = String(c.u || "").replace(/^webcal:/i, "https:");
          if (!/^https:\/\//i.test(url)) throw new Error("indirizzo non valido");
          const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
          if (r.getResponseCode() !== 200) throw new Error("HTTP " + r.getResponseCode());
          leggiIcs_(r.getContentText(), fmtGiorno_).forEach(ev => eventi.push({
            room: room, canale: c.n, uid: ev.uid || (ev.ci + "_" + ev.co), ci: ev.ci, co: ev.co, titolo: ev.titolo || ""
          }));
        } catch (err) { errori.push({ room: room, canale: c.n, errore: String(err.message || err) }); }
      });
    });
    return json_({ ok: true, eventi: eventi, errori: errori });
  }
  return json_({ ok: true, ts: d.ts });
}

/* ---------- funzioni pure (si possono provare anche fuori da Google) ---------- */
function giornoDopo_(iso) {
  const p = iso.split("-").map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + 1)).toISOString().slice(0, 10);
}

// Un evento per ogni prenotazione non annullata della camera. Niente nomi ospiti: ai portali basta "Non disponibile".
// "excl": non rimanda a un portale le sue stesse prenotazioni.
function creaIcs_(pren, room, excl, ora) {
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ALMA ProFile Manager//IT", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:ALMA " + room];
  pren.filter(b => b.room === room && b.status !== "Annullata" && b.ci && b.co &&
      (!excl || String(b.chan).toLowerCase() !== String(excl).toLowerCase()))
    .forEach(b => L.push("BEGIN:VEVENT", "UID:" + b.id + "@alma-domus", "DTSTAMP:" + ora,
      "DTSTART;VALUE=DATE:" + b.ci.replace(/-/g, ""), "DTEND;VALUE=DATE:" + b.co.replace(/-/g, ""),
      "SUMMARY:Non disponibile", "TRANSP:OPAQUE", "END:VEVENT"));
  L.push("END:VCALENDAR");
  return L.join("\r\n") + "\r\n";
}

function dataIcs_(v, fmt) {
  const m = /^(\d{4})(\d{2})(\d{2})(T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(String(v).trim());
  if (!m) return "";
  if (m[4] && m[8] === "Z") return fmt(new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[5], +m[6], +m[7])));
  return m[1] + "-" + m[2] + "-" + m[3];
}

function leggiIcs_(testo, fmt) {
  const righe = [];
  String(testo).replace(/\r\n?/g, "\n").split("\n").forEach(r => {
    if (/^[ \t]/.test(r) && righe.length) righe[righe.length - 1] += r.slice(1); else righe.push(r);
  });
  const ev = []; let c = null;
  righe.forEach(r => {
    if (r === "BEGIN:VEVENT") { c = {}; return; }
    if (r === "END:VEVENT") {
      if (c && c.ci) { if (!c.co || c.co <= c.ci) c.co = giornoDopo_(c.ci); ev.push(c); }
      c = null; return;
    }
    if (!c) return;
    const i = r.indexOf(":"); if (i < 0) return;
    const nome = r.slice(0, i).split(";")[0].toUpperCase(), val = r.slice(i + 1);
    if (nome === "DTSTART") c.ci = dataIcs_(val, fmt);
    else if (nome === "DTEND") c.co = dataIcs_(val, fmt);
    else if (nome === "UID") c.uid = val.trim();
    else if (nome === "SUMMARY") c.titolo = val.replace(/\\n/gi, " ").replace(/\\,/g, ",").trim();
    else if (nome === "STATUS") c.stato = val.trim().toUpperCase();
  });
  return ev.filter(e => e.stato !== "CANCELLED" && e.ci);
}
