/**
 * ALMA - server: calendari iCal, mail e avvisi
 *
 * Questo script gira sui server Google anche quando ALMA è chiusa. Ogni 5 minuti:
 *  - legge i calendari dei portali (Booking, Airbnb...) e li salva su Firestore;
 *  - ti avvisa in ALMA (e per mail) se due prenotazioni si sovrappongono nella stessa camera;
 *  - legge la tua posta Gmail non letta (messaggi con etichetta "ALMA" o di ospiti con prenotazione)
 *    e la mostra nella scheda Mail di ALMA;
 *  - manda le mail automatiche agli ospiti (conferma, promemoria, ringraziamento) se attivate.
 * Inoltre invia le mail scritte da te nella scheda Mail e pubblica il calendario .ics di ogni camera.
 *
 * Installazione (una volta sola, circa 10 minuti):
 * 1) Console Firebase > Impostazioni progetto (ingranaggio) > Account di servizio >
 *    "Genera nuova chiave privata". Si scarica un file .json: aprilo con un editor di testo.
 * 2) Apri script.google.com > Nuovo progetto (oppure il progetto già creato) e incolla questo codice.
 *    Nel codice qui sotto controlla solo EMAIL: i segreti NON si scrivono nel codice.
 * 3) Impostazioni progetto (ingranaggio a sinistra) > Proprietà dello script > Aggiungi proprietà:
 *      CHIAVE       tutto il contenuto del file .json
 *      TOKEN        un codice lungo e segreto: finisce nei link che dai a Booking/Airbnb
 *                   (serve solo a leggere il calendario). Se avevi già un TOKEN, usa lo stesso.
 *      CODICE_APP   un altro codice lungo e segreto, DIVERSO dal TOKEN: resta solo dentro ALMA
 *                   e autorizza invio mail, lettura posta e controllo.
 *    Salva. Così, quando aggiorni il codice, basta incollarlo sopra il vecchio.
 * 4) Esegui la funzione "autorizza" e accetta le autorizzazioni (Gmail, Drive, connessioni esterne).
 *    Poi esegui "attivaControllo": crea il controllo automatico ogni 5 minuti.
 * 5) Distribuisci > Nuova distribuzione > App web (o "Nuova versione" se esiste già)
 *      Esegui come: Me      Chi ha accesso: Chiunque
 *    Copia l'indirizzo che finisce con /exec.
 * 6) In ALMA: Gestore > Calendari iCal > Collegamento: incolla indirizzo, TOKEN e CODICE_APP.
 * 7) Gmail: crea un filtro che applica l'etichetta "ALMA" ai messaggi dei portali
 *    (per esempio da @booking.com e @airbnb.com): compariranno nella scheda Mail.
 *
 * Limiti di Google: circa 100 destinatari al giorno da un account Gmail gratuito.
 * Se modifichi il codice: Distribuisci > Gestisci distribuzioni > matita > Nuova versione.
 */

// TOKEN e CODICE_APP stanno nelle Proprietà dello script (vedi istruzioni), non qui.
const seg_ = n => PropertiesService.getScriptProperties().getProperty(n) || "";
const ok_ = (dato, n) => !!seg_(n) && dato === seg_(n);
const EMAIL = "info.almadomus@gmail.com"; // dove arrivano gli avvisi e dove rispondono gli ospiti
const NOME_MITTENTE = "ALMA B&B"; // nome che l'ospite vede come mittente
const PROGETTO = "alma-domus-3e27c";
const FUSO = "Europe/Rome";

function autorizza() {
  GmailApp.getInboxUnreadCount();
  LockService.getScriptLock();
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

function conLock_(fn) {
  const l = LockService.getScriptLock(); l.waitLock(25000);
  try { return fn(); } finally { l.releaseLock(); }
}

/* ---------- avvisi (compaiono nella scheda Mail di ALMA) ---------- */
function alert_(tipo, titolo, testo, chiave) {
  return conLock_(() => {
    const l = leggi_("mail-alert", []), id = tipo + ":" + chiave;
    if (l.some(a => a.id === id)) return false;
    l.unshift({ id: id, t: new Date().toISOString(), tipo: tipo, titolo: titolo, testo: testo });
    const limite = Date.now() - 45 * 864e5;
    scrivi_("mail-alert", l.filter(a => Date.parse(a.t) > limite).slice(0, 80));
    return true;
  });
}

/* ---------- posta in arrivo ---------- */
function aggiornaPosta_() {
  const ospiti = [];
  leggi_("prenotazioni", []).forEach(b => { const m = String(b.mail || "").trim().toLowerCase(); if (/^\S+@\S+\.\S+$/.test(m) && ospiti.indexOf(m) < 0) ospiti.push(m); });
  const q = "in:inbox is:unread newer_than:30d (label:ALMA" + (ospiti.length ? " OR from:(" + ospiti.slice(0, 40).join(" OR ") + ")" : "") + ")";
  const items = GmailApp.search(q, 0, 30).map(t => {
    const m = t.getMessages(), u = m[m.length - 1];
    return { id: t.getId(), da: u.getFrom(), oggetto: t.getFirstMessageSubject(), data: u.getDate().toISOString(),
      testo: u.getPlainBody().replace(/\r/g, "").split("\n").filter(r => !/^>/.test(r)).join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 1500),
      link: "https://mail.google.com/mail/u/0/#inbox/" + t.getId() };
  });
  conLock_(() => { if (JSON.stringify(leggi_("mail-posta", [])) !== JSON.stringify(items)) scrivi_("mail-posta", items); });
}
function rimuoviPosta_(id) {
  conLock_(() => scrivi_("mail-posta", leggi_("mail-posta", []).filter(x => x.id !== id)));
}

/* ---------- invio mail ---------- */
function voce_(a, oggetto, tipo, chi, esito, id) {
  return { id: id || ("m" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)), t: new Date().toISOString(), a: a, oggetto: String(oggetto).slice(0, 200), tipo: tipo, da: chi || "", esito: esito };
}
function aggiungiLog_(voci) { const l = leggi_("mail-log", []); voci.forEach(v => l.unshift(v)); scrivi_("mail-log", l.slice(0, 200)); }
function invia_(a, oggetto, testo, tipo, chi, id) {
  let esito = "ok";
  try { GmailApp.sendEmail(a, String(oggetto).slice(0, 200), String(testo), { name: NOME_MITTENTE, replyTo: EMAIL }); }
  catch (err) { esito = "errore: " + String(err.message || err).slice(0, 120); }
  return voce_(a, oggetto, tipo, chi, esito, id);
}

function doPost(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (x) { return json_({ ok: false, errore: "richiesta non valida" }); }
  if (!ok_(b.codice, "CODICE_APP")) return json_({ ok: false, errore: "non autorizzato" });
  try {
    if (b.azione === "invia") {
      const a = String(b.a || "").trim();
      if (!/^\S+@\S+\.\S+$/.test(a)) return json_({ ok: false, errore: "destinatario non valido" });
      if (!String(b.testo || "").trim()) return json_({ ok: false, errore: "testo vuoto" });
      const v = invia_(a, b.oggetto || "(senza oggetto)", b.testo, "manuale", b.chi);
      conLock_(() => aggiungiLog_([v]));
      return json_({ ok: v.esito === "ok", voce: v, errore: v.esito });
    }
    if (b.azione === "rispondi") {
      const t = GmailApp.getThreadById(String(b.id));
      if (!t) return json_({ ok: false, errore: "conversazione non trovata" });
      if (!String(b.testo || "").trim()) return json_({ ok: false, errore: "testo vuoto" });
      const m = t.getMessages(), u = m[m.length - 1];
      t.reply(String(b.testo), { name: NOME_MITTENTE });
      t.markRead();
      const v = voce_(u.getFrom(), "Re: " + t.getFirstMessageSubject(), "risposta", b.chi, "ok");
      conLock_(() => aggiungiLog_([v]));
      rimuoviPosta_(String(b.id));
      return json_({ ok: true, voce: v });
    }
    if (b.azione === "letto") {
      const t = GmailApp.getThreadById(String(b.id));
      if (t) t.markRead();
      rimuoviPosta_(String(b.id));
      return json_({ ok: true });
    }
  } catch (err) { return json_({ ok: false, errore: String(err.message || err) }); }
  return json_({ ok: false, errore: "azione sconosciuta" });
}

/* ---------- mail automatiche agli ospiti ---------- */
function automatici_() {
  const cfg = leggi_("mail-auto", {});
  if (!(cfg.conferma && cfg.conferma.on) && !(cfg.promemoria && cfg.promemoria.on) && !(cfg.grazie && cfg.grazie.on)) return;
  const oggi = Utilities.formatDate(new Date(), FUSO, "yyyy-MM-dd"), ora = +Utilities.formatDate(new Date(), FUSO, "H");
  const errori = [];
  conLock_(() => {
    const dov = dovute_(cfg, leggi_("prenotazioni", []), leggi_("mail-log", []), oggi, ora).slice(0, 8);
    const voci = dov.map(d => {
      const v = invia_(d.b.mail.trim(), riempi_(d.m.oggetto, d.b), riempi_(d.m.testo, d.b), d.tipo, "automatica", d.id);
      if (v.esito !== "ok") errori.push({ id: d.id, testo: d.b.guest + ": " + v.esito });
      return v;
    });
    if (voci.length) aggiungiLog_(voci);
  });
  errori.forEach(e => alert_("errore", "Mail automatica non inviata", e.testo, e.id));
}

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

  const oggi = Utilities.formatDate(new Date(), FUSO, "yyyy-MM-dd"), extra = [];
  avvisiEventi_(imp, prima, eventi, errori, oggi, leggi_("mail-auto", {}));

  const manuali = leggi_("prenotazioni", []).filter(b => b.src !== "ical");
  const conflitti = trovaConflitti_(manuali, eventi);
  avvisa_(conflitti);
  try { aggiornaPosta_(); } catch (err) { extra.push({ room: "", canale: "Posta", errore: String(err.message || err) }); }
  try { automatici_(); } catch (err) { extra.push({ room: "", canale: "Mail automatiche", errore: String(err.message || err) }); }
  const stato = { ts: new Date().toISOString(), errori: errori.concat(extra), conflitti: conflitti.map(c => c.testo) };
  scrivi_("ical-stato", stato);
  return stato;
}

// Avvisi per ALMA: nuove prenotazioni dai portali, prenotazioni tolte, calendari illeggibili.
// Un calendario collegato da poco non genera avvisi per le prenotazioni che aveva già.
function avvisiEventi_(imp, prima, eventi, errori, oggi, cfg) {
  const props = PropertiesService.getScriptProperties();
  let noti = []; try { noti = JSON.parse(props.getProperty("coppie") || "[]"); } catch (e) {}
  const coppie = [];
  Object.keys(imp).forEach(r => (imp[r] || []).forEach(c => coppie.push(r + "|" + c.n)));
  const giaNote = coppie.filter(c => noti.indexOf(c) >= 0);
  const k = e => e.room + "|" + e.canale + "|" + e.uid, p = e => e.room + "|" + e.canale;
  const prec = {}, ora = {};
  prima.forEach(e => prec[k(e)] = 1); eventi.forEach(e => ora[k(e)] = 1);
  const righe = [], f = d => d.split("-").reverse().join("/");
  eventi.forEach(e => { if (!prec[k(e)] && giaNote.indexOf(p(e)) >= 0 && e.co >= oggi && alert_("prenotazione", "Nuova prenotazione da " + e.canale, e.room + ": " + e.ci + " → " + e.co, k(e))) righe.push("• NUOVA da " + e.canale + " - " + e.room + ": " + f(e.ci) + " → " + f(e.co)); });
  prima.forEach(e => { if (!ora[k(e)] && giaNote.indexOf(p(e)) >= 0 && e.co >= oggi && alert_("annullata", "Prenotazione tolta da " + e.canale, e.room + ": " + e.ci + " → " + e.co, k(e) + "|" + e.ci)) righe.push("• TOLTA da " + e.canale + " - " + e.room + ": " + f(e.ci) + " → " + f(e.co)); });
  // mail a te: attiva di default, si disattiva in ALMA (Mail > Automatiche)
  if (righe.length && !(cfg.notifica && cfg.notifica.on === false))
    GmailApp.sendEmail(EMAIL, "ALMA: " + (righe.length > 1 ? righe.length + " novità dai portali" : righe[0].indexOf("NUOVA") >= 0 ? "nuova prenotazione dai portali" : "prenotazione tolta da un portale"), righe.join("\n") + "\n\nLa trovi in ALMA, scheda Mail > Avvisi.");
  errori.forEach(e => alert_("errore", "Calendario non leggibile: " + e.canale, e.room + " (" + e.errore + ")", e.room + "|" + e.canale + "|" + oggi));
  props.setProperty("coppie", JSON.stringify(coppie));
}

function avvisa_(conflitti) {
  const props = PropertiesService.getScriptProperties();
  let noti = []; try { noti = JSON.parse(props.getProperty("noti") || "[]"); } catch (e) {}
  const nuovi = conflitti.filter(c => noti.indexOf(c.chiave) < 0);
  nuovi.forEach(c => alert_("sovrapposizione", "Doppia prenotazione", c.testo, c.chiave));
  if (nuovi.length) {
    GmailApp.sendEmail(EMAIL, "ALMA: DOPPIA PRENOTAZIONE da risolvere",
      "Due prenotazioni si sovrappongono nella stessa camera:\n\n" + nuovi.map(c => "• " + c.testo).join("\n") +
      "\n\nCancella o sposta una delle due dal portale interessato prima possibile.");
  }
  props.setProperty("noti", JSON.stringify(conflitti.map(c => c.chiave)));
}

/* ---------- richieste web: feed .ics e controllo immediato ---------- */
function doGet(e) {
  const p = e.parameter || {};
  if (p.action === "feed") {
    if (!ok_(p.tok, "TOKEN")) return ContentService.createTextOutput("non autorizzato");
    const manuali = leggi_("prenotazioni", []).filter(b => b.src !== "ical");
    const ora = Utilities.formatDate(new Date(), "UTC", "yyyyMMdd'T'HHmmss'Z'");
    return ContentService.createTextOutput(creaIcs_(unisci_(manuali, leggi_("ical-eventi", [])), p.room || "", p.excl || "", ora))
      .setMimeType(ContentService.MimeType.ICAL);
  }
  if (!ok_(p.app, "CODICE_APP")) return json_({ ok: false, errore: "non autorizzato" });
  if (p.action === "sync") {
    try { return json_({ ok: true, stato: controllo() }); }
    catch (err) { return json_({ ok: false, errore: String(err.message || err) }); }
  }
  return json_({ ok: true });
}
const json_ = o => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);

/* ---------- funzioni pure (si possono provare anche fuori da Google) ---------- */
function giornoPiu_(iso, n) {
  const p = iso.split("-").map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10);
}
const giornoDopo_ = iso => giornoPiu_(iso, 1);

// Sostituisce {nome} {camera} {arrivo} {partenza} {notti} nei modelli delle mail automatiche
function riempi_(t, b) {
  const f = d => String(d).split("-").reverse().join("/"), notti = Math.round((Date.parse(b.co) - Date.parse(b.ci)) / 864e5);
  return String(t || "").replace(/\{nome\}/g, b.guest || "").replace(/\{camera\}/g, b.room || "").replace(/\{arrivo\}/g, f(b.ci))
    .replace(/\{partenza\}/g, f(b.co)).replace(/\{notti\}/g, String(notti));
}

// Quali mail automatiche vanno inviate adesso (solo prenotazioni nostre, confermate, con email dell'ospite).
// conferma: solo prenotazioni create dopo l'attivazione; promemoria: N giorni prima dall'ora 9; grazie: il giorno della partenza dall'ora 12.
function dovute_(cfg, pren, log, oggi, ora) {
  const fatti = {}; log.forEach(l => fatti[l.id] = 1);
  const out = [], c = cfg.conferma, p = cfg.promemoria, g = cfg.grazie;
  const aggiungi = (id, tipo, b, m) => { if (!fatti[id]) out.push({ id: id, tipo: tipo, b: b, m: m }); };
  pren.forEach(b => {
    if (b.src === "ical" || b.status !== "Confermata" || !b.ci || !b.co || !/^\S+@\S+\.\S+$/.test(String(b.mail || "").trim())) return;
    if (c && c.on && b.co >= oggi && /^[0-9a-z]{8}$/.test(b.id) && parseInt(b.id, 36) >= Date.parse(c.da || "")) aggiungi("conferma:" + b.id, "conferma", b, c);
    if (p && p.on && ora >= 9 && b.ci === giornoPiu_(oggi, +p.giorni || 2)) aggiungi("promemoria:" + b.id + ":" + b.ci, "promemoria", b, p);
    if (g && g.on && ora >= 12 && b.co === oggi) aggiungi("grazie:" + b.id + ":" + b.co, "grazie", b, g);
  });
  return out;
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
