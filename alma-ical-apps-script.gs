/**
 * ALMA - sincronizzazione calendari iCal (Booking, Airbnb e altri portali)
 *
 * Questo script gira sui server Google anche quando ALMA è chiusa:
 *  - ogni 5 minuti legge i calendari dei portali, li salva su Firestore (ALMA li mostra subito)
 *    e ti manda una mail se due prenotazioni si sovrappongono nella stessa camera;
 *  - pubblica un calendario .ics per ogni camera, costruito al momento dalle prenotazioni
 *    di Firestore (sempre aggiornato, anche se modifichi da un altro dispositivo).
 *
 * Installazione (una volta sola, circa 10 minuti):
 * 1) Console Firebase > Impostazioni progetto (ingranaggio) > Account di servizio >
 *    "Genera nuova chiave privata". Si scarica un file .json: aprilo con un editor di testo.
 * 2) Apri script.google.com > Nuovo progetto e incolla questo codice.
 * 3) Cambia TOKEN (un codice lungo e segreto a tua scelta) ed EMAIL qui sotto.
 * 4) Impostazioni progetto (ingranaggio a sinistra) > Proprietà dello script > Aggiungi proprietà:
 *      Proprietà: CHIAVE      Valore: tutto il contenuto del file .json
 *    Salva. (La chiave resta qui: non incollarla altrove e non condividerla.)
 * 5) Esegui la funzione "autorizza" e accetta le autorizzazioni. Poi esegui "attivaControllo":
 *    crea il controllo automatico ogni 5 minuti.
 * 6) Distribuisci > Nuova distribuzione > App web
 *      Esegui come: Me      Chi ha accesso: Chiunque
 *    Copia l'indirizzo che finisce con /exec.
 * 7) In ALMA: Gestore > Calendari iCal > Collegamento: incolla indirizzo e codice (TOKEN).
 *
 * Se modifichi il codice: Distribuisci > Gestisci distribuzioni > matita > Nuova versione.
 */

const TOKEN = "scrivi-qui-un-codice-lungo-e-segreto";
const EMAIL = "info.almadomus@gmail.com"; // dove arrivano gli avvisi di doppia prenotazione
const PROGETTO = "alma-domus-3e27c";
const FUSO = "Europe/Rome";

function autorizza() {
  MailApp.getRemainingDailyQuota();
  UrlFetchApp.fetch("https://www.google.com", { muteHttpExceptions: true });
  accessToken_();
}

function attivaControllo() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "controllo").forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("controllo").timeBased().everyMinutes(5).create();
}

/* ---------- accesso a Firestore con l'account di servizio ---------- */
function accessToken_() {
  const cache = CacheService.getScriptCache(), nota = cache.get("at");
  if (nota) return nota;
  const sa = JSON.parse(PropertiesService.getScriptProperties().getProperty("CHIAVE"));
  const now = Math.floor(Date.now() / 1000);
  const enc = o => Utilities.base64EncodeWebSafe(JSON.stringify(o)).replace(/=+$/, "");
  const da = enc({ alg: "RS256", typ: "JWT" }) + "." + enc({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  const firma = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(da, sa.private_key)).replace(/=+$/, "");
  const r = UrlFetchApp.fetch("https://oauth2.googleapis.com/token", { method: "post", payload: { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: da + "." + firma }, muteHttpExceptions: true });
  const t = JSON.parse(r.getContentText()).access_token;
  if (!t) throw new Error("accesso a Firestore non riuscito");
  cache.put("at", t, 3000);
  return t;
}
const fsUrl_ = id => "https://firestore.googleapis.com/v1/projects/" + PROGETTO + "/databases/(default)/documents/alma/" + id;

// ALMA salva ogni sezione come documento { v: "<testo JSON>" }
function leggi_(id, vuoto) {
  const r = UrlFetchApp.fetch(fsUrl_(id), { headers: { Authorization: "Bearer " + accessToken_() }, muteHttpExceptions: true });
  if (r.getResponseCode() === 404) return vuoto;
  if (r.getResponseCode() !== 200) throw new Error("lettura " + id + ": HTTP " + r.getResponseCode());
  try { return JSON.parse(JSON.parse(r.getContentText()).fields.v.stringValue); } catch (e) { return vuoto; }
}
function scrivi_(id, valore) {
  const r = UrlFetchApp.fetch(fsUrl_(id) + "?updateMask.fieldPaths=v", {
    method: "patch", contentType: "application/json", headers: { Authorization: "Bearer " + accessToken_() },
    payload: JSON.stringify({ fields: { v: { stringValue: JSON.stringify(valore) } } }), muteHttpExceptions: true
  });
  if (r.getResponseCode() !== 200) throw new Error("scrittura " + id + ": HTTP " + r.getResponseCode());
}
const fmtGiorno_ = d => Utilities.formatDate(d, FUSO, "yyyy-MM-dd");

/* ---------- controllo automatico (ogni 5 minuti) ---------- */
function controllo() {
  const cfg = leggi_("ical", {}), imp = cfg.imp || {};
  const prima = leggi_("ical-eventi", []);
  let eventi = [], errori = [];
  Object.keys(imp).forEach(room => (imp[room] || []).forEach(c => {
    try {
      const url = String(c.u || "").replace(/^webcal:/i, "https:");
      if (!/^https:\/\//i.test(url)) throw new Error("indirizzo non valido");
      const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
      if (r.getResponseCode() !== 200) throw new Error("HTTP " + r.getResponseCode());
      leggiIcs_(r.getContentText(), fmtGiorno_).forEach(ev => eventi.push({ room: room, canale: c.n, uid: ev.uid || (ev.ci + "_" + ev.co), ci: ev.ci, co: ev.co, titolo: ev.titolo || "" }));
    } catch (err) {
      errori.push({ room: room, canale: c.n, errore: String(err.message || err) });
      prima.filter(e => e.room === room && e.canale === c.n).forEach(e => eventi.push(e)); // se il portale non risponde tengo l'ultimo stato noto
    }
  }));
  eventi.sort((a, b) => (a.room + a.canale + a.ci + a.uid).localeCompare(b.room + b.canale + b.ci + b.uid));
  if (JSON.stringify(eventi) !== JSON.stringify(prima)) scrivi_("ical-eventi", eventi);

  const manuali = leggi_("prenotazioni", []).filter(b => b.src !== "ical");
  const conflitti = trovaConflitti_(manuali, eventi);
  avvisa_(conflitti);
  const stato = { ts: new Date().toISOString(), errori: errori, conflitti: conflitti.map(c => c.testo) };
  scrivi_("ical-stato", stato);
  return stato;
}

function avvisa_(conflitti) {
  const props = PropertiesService.getScriptProperties();
  let noti = []; try { noti = JSON.parse(props.getProperty("noti") || "[]"); } catch (e) {}
  const nuovi = conflitti.filter(c => noti.indexOf(c.chiave) < 0);
  if (nuovi.length) {
    MailApp.sendEmail(EMAIL, "ALMA: DOPPIA PRENOTAZIONE da risolvere",
      "Due prenotazioni si sovrappongono nella stessa camera:\n\n" + nuovi.map(c => "• " + c.testo).join("\n") +
      "\n\nCancella o sposta una delle due dal portale interessato prima possibile.");
  }
  props.setProperty("noti", JSON.stringify(conflitti.map(c => c.chiave)));
}

/* ---------- richieste web: feed .ics e controllo immediato ---------- */
function doGet(e) {
  const p = e.parameter || {};
  if (p.tok !== TOKEN) return ContentService.createTextOutput("non autorizzato");
  if (p.action === "feed") {
    const manuali = leggi_("prenotazioni", []).filter(b => b.src !== "ical");
    const ora = Utilities.formatDate(new Date(), "UTC", "yyyyMMdd'T'HHmmss'Z'");
    return ContentService.createTextOutput(creaIcs_(unisci_(manuali, leggi_("ical-eventi", [])), p.room || "", p.excl || "", ora))
      .setMimeType(ContentService.MimeType.ICAL);
  }
  if (p.action === "sync") {
    try { return json_({ ok: true, stato: controllo() }); }
    catch (err) { return json_({ ok: false, errore: String(err.message || err) }); }
  }
  return json_({ ok: true });
}
const json_ = o => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);

/* ---------- funzioni pure (si possono provare anche fuori da Google) ---------- */
function giornoDopo_(iso) {
  const p = iso.split("-").map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + 1)).toISOString().slice(0, 10);
}

// Prenotazioni manuali + eventi importati dai portali (quelli identici a una prenotazione nostra vengono ignorati)
function unisci_(manuali, eventi) {
  const att = manuali.filter(b => b.status !== "Annullata");
  const imp = eventi.filter(e => !att.some(b => b.room === e.room && b.ci === e.ci && b.co === e.co))
    .map(e => ({ id: "imp-" + String(e.canale + "-" + e.uid).replace(/[^A-Za-z0-9]+/g, "_"), room: e.room, ci: e.ci, co: e.co, status: "Confermata", chan: e.canale, guest: e.canale }));
  return manuali.concat(imp);
}

function trovaConflitti_(manuali, eventi) {
  const l = unisci_(manuali, eventi).filter(b => b.status !== "Annullata" && b.ci && b.co);
  const out = [];
  for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) {
    const a = l[i], b = l[j];
    if (a.room === b.room && a.ci < b.co && b.ci < a.co) {
      const k = [a.id, b.id].sort();
      out.push({ chiave: a.room + "|" + k[0] + "|" + k[1],
        testo: a.room + ": " + (a.guest || a.chan) + " (" + a.chan + ", " + a.ci + " → " + a.co + ") e " + (b.guest || b.chan) + " (" + b.chan + ", " + b.ci + " → " + b.co + ")" });
    }
  }
  return out;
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
