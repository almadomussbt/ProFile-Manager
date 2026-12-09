/**
 * ALMA - server: calendari iCal, mail e avvisi
 *
 * Questo script gira sui server Google anche quando ALMA è chiusa. Ogni 5 minuti:
 *  - legge i calendari dei portali (Booking, Airbnb...) e li salva su Firestore;
 *  - ti avvisa in ALMA (e per mail) se due prenotazioni si sovrappongono nello stesso appartamento;
 *  - legge la tua posta Gmail non letta (messaggi con etichetta "ALMA" o di ospiti con prenotazione)
 *    e la mostra nella scheda Mail di ALMA;
 *  - manda le mail automatiche agli ospiti (conferma, promemoria, ringraziamento) se attivate.
 * Inoltre invia le mail scritte da te nella scheda Mail e pubblica il calendario .ics di ogni appartamento.
 * Riceve anche le richieste di prenotazione dal modulo pubblico (richiesta.html): le salva "In attesa",
 * ti avvisa per mail e in ALMA, e quando le confermi o le annulli scrive a te e all'ospite.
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
const NOME_MITTENTE = "ALMA DOMUS"; // nome che l'ospite vede come mittente
const PROGETTO = "alma-domus-3e27c";
const FUSO = "Europe/Rome";

function autorizza() {
  GmailApp.getInboxUnreadCount();
  LockService.getScriptLock();
  UrlFetchApp.fetch("https://www.google.com", { muteHttpExceptions: true });
  accessToken_();
}

// Controlla le proprietà dello script senza mostrarne i valori: esegui "verifica" e leggi il registro (Esecuzioni / Log)
function verifica() {
  ["CHIAVE", "TOKEN", "CODICE_APP"].forEach(n => {
    const v = seg_(n);
    Logger.log(n + ": " + (v ? "impostata (" + v.length + " caratteri" + (v !== v.trim() ? ", ATTENZIONE: spazi all'inizio o alla fine" : "") + (/^["']|["']$/.test(v) ? ", ATTENZIONE: virgolette all'inizio o alla fine" : "") + ")" : "MANCANTE"));
  });
  Logger.log(seg_("TOKEN") && seg_("TOKEN") === seg_("CODICE_APP") ? "ATTENZIONE: TOKEN e CODICE_APP sono uguali, devono essere diversi" : "TOKEN e CODICE_APP: diversi, ok");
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
function invia_(a, oggetto, testo, tipo, chi, id, replyTo) {
  let esito = "ok";
  try { GmailApp.sendEmail(a, String(oggetto).slice(0, 200), String(testo), { name: NOME_MITTENTE, replyTo: replyTo || EMAIL }); }
  catch (err) { esito = "errore: " + String(err.message || err).slice(0, 120); }
  return voce_(a, oggetto, tipo, chi, esito, id);
}

function doPost(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (x) { return json_({ ok: false, errore: "richiesta non valida" }); }
  if (b && b.room) b.room = stanzaAttuale_(b.room);
  if (b.azione === "richiesta") { try { return richiesta_(b); } catch (err) { return json_({ ok: false, errore: "Errore del server: riprova più tardi." }); } }
  if (!ok_(b.codice, "CODICE_APP")) return json_({ ok: false, errore: "non autorizzato" });
  try {
    if (b.azione === "coupon-usa" || b.azione === "coupon-libera") { // prenotazioni inserite a mano in ALMA
      const id = String(b.id || ""), k = NORM_(b.coupon), oggi = Utilities.formatDate(new Date(), FUSO, "yyyy-MM-dd");
      if (!id || !k) return json_({ ok: false, errore: "dati mancanti" });
      let out = { ok: true };
      conLock_(() => {
        const usi = leggi_("coupon-usi", {}), altri = (usi[k] || []).filter(x => x !== id);
        if (b.azione === "coupon-libera") { usi[k] = altri; scrivi_("coupon-usi", usi); return; }
        const copia = Object.assign({}, usi); copia[k] = altri; // la stessa prenotazione non conta contro il limite
        const v = validaCoupon_(leggi_("coupon", []), copia, b.coupon, String(b.room || ""), oggi);
        if (!v.ok) { out = { ok: false, errore: v.motivo }; return; }
        usi[k] = altri.concat(id); scrivi_("coupon-usi", usi);
        out = { ok: true, coupon: { codice: v.c.codice, tipo: v.c.tipo, valore: v.c.valore, maxNotti: v.c.maxNotti || 0 }, descrizione: descCoupon_(v.c),
          stima: /^\d{4}-\d{2}-\d{2}$/.test(b.ci || "") && /^\d{4}-\d{2}-\d{2}$/.test(b.co || "") && b.co > b.ci ? stimaCoupon_(v.c, prezziNotti_(String(b.room || ""), String(b.chan || ""), b.ci, b.co)) : null };
      });
      return json_(out);
    }
    if (b.azione === "decidi") {
      const stato = b.stato === "Confermata" || b.stato === "Annullata" ? b.stato : "";
      if (!stato) return json_({ ok: false, errore: "stato non valido" });
      let r = null, cambiata = false;
      conLock_(() => {
        const l = leggi_("richieste", []); r = l.find(x => x.id === String(b.id));
        if (r && r.stato !== stato) {
          r.stato = stato; r.decisa = new Date().toISOString(); cambiata = true; scrivi_("richieste", l);
          if (r.coupon) { // annullata: l'uso torna disponibile; confermata: l'uso è conteggiato
            const usi = leggi_("coupon-usi", {}), k = NORM_(r.coupon.codice), senza = (usi[k] || []).filter(x => x !== r.id);
            usi[k] = stato === "Annullata" ? senza : senza.concat(r.id); scrivi_("coupon-usi", usi);
          }
        }
      });
      if (!r) return json_({ ok: false, errore: "richiesta non trovata" });
      if (cambiata) {
        const voci = decisione_(r, stato, b.chi, leggi_("mail-auto", {}));
        conLock_(() => aggiungiLog_(voci));
        const ko = voci.filter(v => v.esito !== "ok");
        if (ko.length) return json_({ ok: true, avviso: "Stato aggiornato, ma una mail non è partita: " + ko[0].esito });
      }
      return json_({ ok: true });
    }
    if (/^prezzi-/.test(String(b.azione))) { const rp = prezziAzione_(b); if (rp) return rp; }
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

/* ---------- coupon ---------- */
// I coupon li crea ALMA (documento "coupon"); lo script tiene solo il conteggio degli usi ("coupon-usi": codice -> id delle richieste).
const NORM_ = c => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
function descCoupon_(c) {
  if (c.tipo === "percentuale") return c.valore + "% di sconto";
  if (c.tipo === "euro") return "€" + c.valore + " di sconto";
  return c.maxNotti ? c.maxNotti + (+c.maxNotti === 1 ? " notte gratuita" : " notti gratuite") : "Soggiorno gratuito";
}
function validaCoupon_(lista, usi, codice, room, oggi) {
  const k = NORM_(codice), c = k ? lista.find(x => NORM_(x.codice) === k) : null;
  if (!c) return { ok: false, motivo: "Codice non valido" };
  if (c.attivo === false) return { ok: false, motivo: "Coupon non attivo", c: c };
  if (c.scade && c.scade < oggi) return { ok: false, motivo: "Coupon scaduto", c: c };
  if (room && c.camere && c.camere.length && c.camere.indexOf(room) < 0) return { ok: false, motivo: "Coupon non valido per questo appartamento", c: c };
  if (((usi || {})[k] || []).length >= (+c.usi || 1)) return { ok: false, motivo: "Coupon esaurito", c: c };
  return { ok: true, c: c };
}
// Importo indicativo: notte per notte. Vale il prezzo scelto in griglia (se c'è), altrimenti il prezzo a notte dell’appartamento;
// per un canale con un prezzo suo (Airbnb, Booking...) vale quel prezzo per tutte le notti.
function prezziNotti_(room, chan, ci, co) {
  const pr = (leggi_("camere", {})[room] || {}).prezzi || {}, base = prezzoCamera_(room, chan);
  const speciale = chan && chan !== "Sito" && +pr[chan] > 0;
  const man = speciale ? {} : ((leggi_("prezzi-auto", {}) || {}).manuali || {})[room] || {}, out = [];
  for (let d = ci, n = 0; d < co && n < 400; d = giornoDopo_(d), n++) out.push(+man[d] > 0 ? +man[d] : base);
  return out;
}
function stimaCoupon_(c, prezzi) {
  const notti = prezzi.length;
  if (!notti || prezzi.some(p => !(p > 0))) return null;
  const r = x => Math.round(x * 100) / 100, somma = l => l.reduce((a, b) => a + b, 0), totale = r(somma(prezzi));
  let sconto = 0;
  if (c.tipo === "percentuale") sconto = totale * (+c.valore || 0) / 100;
  else if (c.tipo === "euro") sconto = Math.min(+c.valore || 0, totale);
  else sconto = somma(prezzi.slice(0, Math.min(+c.maxNotti || notti, notti)));
  sconto = r(Math.min(sconto, totale));
  return { notti: notti, prezzoNotte: r(totale / notti), totale: totale, sconto: sconto, finale: r(totale - sconto) };
}
// prezzo a notte dell’appartamento per il canale (se manca, quello "Sito")
const prezzoCamera_ = (room, chan) => { const c = (leggi_("camere", {})[room] || {}).prezzi || {}; return +c[chan] > 0 ? +c[chan] : (+c.Sito > 0 ? +c.Sito : 0); };
const nottiTra_ = (ci, co) => Math.round((Date.parse(co) - Date.parse(ci)) / 864e5);
// Un blocco più lungo di 90 notti è una chiusura del calendario (per esempio un appartamento non ancora in vendita), non un soggiorno:
// continua a bloccare le date, ma non genera avvisi "nuova prenotazione", "tolta dal portale" o "doppia prenotazione".
const chiusura_ = e => nottiTra_(e.ci, e.co) > 90;
// Airbnb segna come "Not available" le notti che non si possono prenotare (finestra di vendita, copie del calendario di ALMA, blocchi):
// non sono prenotazioni, quindi si ignorano del tutto. Le prenotazioni vere di Airbnb hanno titolo "Reserved".
const bloccoAirbnb_ = e => /airbnb/i.test(String(e.canale || "")) && /not available|non disponibile/i.test(String(e.titolo || ""));
function coupon_(p) { // pubblico: verifica un codice (nessun dato personale, nessun effetto)
  const oggi = Utilities.formatDate(new Date(), FUSO, "yyyy-MM-dd");
  if (!limite_("rl_cp", 300, 3600)) return json_({ ok: true, valido: false, motivo: "Troppi tentativi, riprova più tardi" });
  const v = validaCoupon_(leggi_("coupon", []), leggi_("coupon-usi", {}), p.c, p.room || "", oggi);
  if (!v.c) return json_({ ok: true, valido: false, motivo: v.motivo });
  const stanze = leggi_("ical", {}).stanze || [], c = v.c;
  let stima = null;
  if (v.ok && p.room && /^\d{4}-\d{2}-\d{2}$/.test(p.ci || "") && /^\d{4}-\d{2}-\d{2}$/.test(p.co || "") && p.co > p.ci) stima = stimaCoupon_(c, prezziNotti_(p.room, "Sito", p.ci, p.co));
  return json_({ ok: true, valido: v.ok, motivo: v.motivo || "", descrizione: descCoupon_(c), tipo: c.tipo, valore: c.valore, camere: c.camere && c.camere.length ? c.camere : stanze, stima: stima });
}

/* ---------- richieste di prenotazione dal modulo pubblico ---------- */
const RISP_DEF = {
  ok: { oggetto: "La tua prenotazione è confermata", testo: "Gentile {nome},\n\nla tua richiesta è stata confermata: {camera}, dal {arrivo} al {partenza} ({notti} notti, {ospiti} ospiti).{coupon}\n\nPer qualsiasi esigenza rispondi pure a questa mail.\n\nA presto" },
  no: { oggetto: "Richiesta di prenotazione non confermata", testo: "Gentile {nome},\n\npurtroppo non possiamo confermare la tua richiesta per {camera}, dal {arrivo} al {partenza}.\nPer altre date o informazioni rispondi pure a questa mail.\n\nUn cordiale saluto" }
};
const rispTpl_ = (cfg, stato) => { const k = stato === "Confermata" ? "ok" : "no"; return Object.assign({}, RISP_DEF[k], (cfg.risp || {})[k] || {}); };
const fData_ = d => String(d).split("-").reverse().join("/");
const MAILOK_ = m => /^\S+@\S+\.\S+$/.test(String(m || "").trim());

function richiesteComePren_() {
  return leggi_("richieste", []).map(r => ({ id: r.id, room: r.room, ci: r.ci, co: r.co, n: r.n, status: r.stato, guest: r.guest, mail: r.mail, chan: "Modulo web", src: "web" }));
}
// Prenotazioni "nostre": inserite in ALMA + richieste del modulo (esclusi i calendari dei portali)
function nostre_() { return leggi_("prenotazioni", []).filter(b => b.src !== "ical" && b.src !== "web").concat(richiesteComePren_()); }

function occupati_(pren, eventi, room) {
  return pren.filter(b => b.room === room && b.status !== "Annullata" && b.ci && b.co).map(b => ({ ci: b.ci, co: b.co }))
    .concat(eventi.filter(e => e.room === room).map(e => ({ ci: e.ci, co: e.co })));
}
const sovrappone_ = (occ, ci, co) => occ.some(o => ci < o.co && o.ci < co);

function validaRichiesta_(b, oggi, stanze, minNotti) {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const d = { room: String(b.room || "").trim(), guest: String(b.guest || "").trim(), mail: String(b.mail || "").trim(), tel: String(b.tel || "").trim().slice(0, 30),
    note: String(b.note || "").trim().slice(0, 500), ci: String(b.ci || ""), co: String(b.co || ""), n: parseInt(b.n, 10), coupon: String(b.coupon || "").trim().slice(0, 30) };
  if (b.hp) return { errore: "Richiesta non valida." };
  if (!(+b.fm >= 3000)) return { errore: "Riprova tra qualche secondo." };
  if (!d.room || d.room.length > 40 || (stanze.length && stanze.indexOf(d.room) < 0)) return { errore: "Appartamento non valido." };
  if (d.guest.length < 2 || d.guest.length > 80) return { errore: "Scrivi nome e cognome." };
  if (!MAILOK_(d.mail) || d.mail.length > 120) return { errore: "Email non valida." };
  if (!iso.test(d.ci) || !iso.test(d.co)) return { errore: "Date non valide." };
  if (d.ci < oggi) return { errore: "La data di arrivo è già passata." };
  if (d.co <= d.ci) return { errore: "La partenza deve essere dopo l'arrivo." };
  if (Math.round((Date.parse(d.co) - Date.parse(d.ci)) / 864e5) > 60) return { errore: "Per soggiorni oltre 60 notti scrivici direttamente." };
  const mn = +((minNotti || {})[d.room]) || 1, nt = Math.round((Date.parse(d.co) - Date.parse(d.ci)) / 864e5);
  if (nt < mn) return { errore: "Per questo appartamento il soggiorno minimo è di " + mn + (mn === 1 ? " notte." : " notti.") };
  if (!(d.n >= 1 && d.n <= 10)) return { errore: "Numero di ospiti non valido." };
  if (b.consenso !== true) return { errore: "Serve il consenso al trattamento dei dati." };
  return { dati: d };
}
function limite_(chiave, max, sec) {
  const c = CacheService.getScriptCache(), n = +c.get(chiave) || 0;
  if (n >= max) return false;
  c.put(chiave, String(n + 1), sec); return true;
}
function riepilogoPren_(b) {
  const notti = Math.round((Date.parse(b.co) - Date.parse(b.ci)) / 864e5);
  return "Ospite: " + b.guest + (b.mail ? " (" + b.mail + ")" : "") + (b.tel ? "\nTelefono: " + b.tel : "") + "\n" + b.room + ": " + fData_(b.ci) + " → " + fData_(b.co) + " (" + notti + " notti, " + (b.n || "?") + " ospiti)" + (b.note ? "\nNote: " + b.note : "")
    + (b.coupon ? "\nCoupon: " + descCoupon_(b.coupon) + " (" + b.coupon.codice + ")" + (b.stima ? "\nImporto indicativo: €" + b.stima.finale + " (totale €" + b.stima.totale + ", sconto €" + b.stima.sconto + ")" : "") : "");
}

function richiesta_(b) {
  const oggi = Utilities.formatDate(new Date(), FUSO, "yyyy-MM-dd");
  const cm_ = leggi_("camere", {}), mnn_ = {}; Object.keys(cm_).forEach(r => { mnn_[r] = +(cm_[r] || {}).minNotti || 1; });
  const v = validaRichiesta_(b, oggi, leggi_("ical", {}).stanze || [], mnn_);
  if (v.errore) return json_({ ok: false, errore: v.errore });
  const d = v.dati; let esito = "", rec = null;
  conLock_(() => {
    if (!limite_("rl_g", 40, 3600) || !limite_("rl_" + d.mail.toLowerCase(), 3, 3600)) { esito = "Troppe richieste ravvicinate: riprova più tardi."; return; }
    if (sovrappone_(occupati_(nostre_(), leggi_("ical-eventi", []), d.room), d.ci, d.co)) { esito = "Le date richieste non sono disponibili."; return; }
    const l = leggi_("richieste", []);
    let cp = null, usi = null;
    if (d.coupon) {
      usi = leggi_("coupon-usi", {});
      const v = validaCoupon_(leggi_("coupon", []), usi, d.coupon, d.room, oggi);
      if (!v.ok) { esito = "Coupon non valido: " + v.motivo.charAt(0).toLowerCase() + v.motivo.slice(1) + ". Toglilo o correggi il codice."; return; }
      cp = v.c;
    }
    rec = { id: "w" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), t: new Date().toISOString(), stato: "In attesa", room: d.room, ci: d.ci, co: d.co, n: d.n, guest: d.guest, mail: d.mail, tel: d.tel, note: d.note };
    if (cp) {
      rec.coupon = { codice: cp.codice, tipo: cp.tipo, valore: cp.valore, maxNotti: cp.maxNotti || 0 };
      rec.stima = stimaCoupon_(cp, prezziNotti_(d.room, "Sito", d.ci, d.co));
      const k = NORM_(cp.codice); usi[k] = (usi[k] || []).concat(rec.id); scrivi_("coupon-usi", usi);
    }
    l.push(rec); scrivi_("richieste", l);
  });
  if (!rec) return json_({ ok: false, errore: esito });
  try {
    const m = invia_(EMAIL, "ALMA: nuova richiesta di prenotazione (IN ATTESA) - " + rec.room,
      "Nuova richiesta dal modulo, stato: IN ATTESA\n\n" + riepilogoPren_(rec) + "\n\nAprila in ALMA > Prenotazioni e scegli Conferma o Annulla. Puoi anche rispondere a questa mail per scrivere all'ospite.",
      "richiesta", "modulo", "richiesta:" + rec.id, rec.mail);
    conLock_(() => aggiungiLog_([m]));
    alert_("richiesta", "Nuova richiesta di prenotazione", rec.guest + " · " + rec.room + " · " + fData_(rec.ci) + " → " + fData_(rec.co) + " · " + rec.n + " ospiti" + (rec.coupon ? " · Coupon " + rec.coupon.codice : ""), rec.id);
  } catch (err) {}
  return json_({ ok: true, coupon: rec.coupon ? descCoupon_(rec.coupon) : "", stima: rec.stima || null });
}

// Mail all'ospite (se ha l'email) e copia a te quando una prenotazione viene confermata o annullata
function decisione_(b, stato, chi, cfg) {
  const t = rispTpl_(cfg, stato), voci = [], etich = stato === "Confermata" ? "CONFERMATA" : "ANNULLATA", ospite = MAILOK_(b.mail);
  if (ospite) voci.push(invia_(b.mail.trim(), riempi_(t.oggetto, b), riempi_(t.testo, b), "decisione", chi || "ALMA", "decisione:" + b.id + ":" + stato));
  voci.push(invia_(EMAIL, "ALMA: prenotazione " + etich + " - " + b.guest,
    "La prenotazione è stata " + etich.toLowerCase() + ".\n\n" + riepilogoPren_(b) + "\n\n" + (ospite ? "L'ospite ha ricevuto la mail." : "L'ospite non ha un'email: non è stato avvisato."),
    "avviso", chi || "ALMA", "avviso:" + b.id + ":" + stato, ospite ? b.mail.trim() : ""));
  return voci;
}

// Prenotazioni inserite in ALMA: avviso a te per le nuove, mail a ospite e a te quando passano a Confermata/Annullata.
// Il primo avvio registra solo lo stato attuale, senza inviare nulla.
function decisioni_(cfg) {
  const dec = !(cfg.decisioni && cfg.decisioni.on === false), notif = !(cfg.notifica && cfg.notifica.on === false);
  const pren = leggi_("prenotazioni", []).filter(b => b.src !== "ical" && b.src !== "web");
  const snap = leggi_("mail-stati", null), nuovo = {};
  pren.forEach(b => nuovo[b.id] = b.status);
  if (snap === null) { scrivi_("mail-stati", nuovo); return; }
  const errori = [], righe = [];
  conLock_(() => {
    const voci = [];
    pren.forEach(b => {
      const prima = snap[b.id];
      if (prima === undefined) { righe.push("• NUOVA in ALMA - " + b.room + ": " + fData_(b.ci) + " → " + fData_(b.co) + " (" + b.guest + ", " + b.status + ")"); return; }
      if (prima !== b.status && dec && (b.status === "Confermata" || b.status === "Annullata") && MAILOK_(b.mail)) {
        decisione_(b, b.status, "ALMA", cfg).forEach(v => { voci.push(v); if (v.esito !== "ok") errori.push({ id: v.id, testo: b.guest + ": " + v.esito }); });
      }
    });
    if (righe.length && notif) voci.push(invia_(EMAIL, "ALMA: " + (righe.length > 1 ? righe.length + " nuove prenotazioni inserite" : "nuova prenotazione inserita"), righe.join("\n"), "avviso", "ALMA", "nuove:" + Date.now().toString(36)));
    if (voci.length) aggiungiLog_(voci);
    scrivi_("mail-stati", nuovo);
  });
  errori.forEach(e => alert_("errore", "Mail non inviata", e.testo, e.id));
}

/* ---------- mail automatiche agli ospiti ---------- */
function automatici_() {
  const cfg = leggi_("mail-auto", {});
  if (!(cfg.conferma && cfg.conferma.on) && !(cfg.promemoria && cfg.promemoria.on) && !(cfg.grazie && cfg.grazie.on)) return;
  const oggi = Utilities.formatDate(new Date(), FUSO, "yyyy-MM-dd"), ora = +Utilities.formatDate(new Date(), FUSO, "H");
  const errori = [];
  conLock_(() => {
    const dov = dovute_(cfg, nostre_(), leggi_("mail-log", []), oggi, ora).slice(0, 8);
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
  const c = CacheService.getScriptCache();
  if (c.get("controllo-in-corso")) return leggi_("ical-stato", { ts: "", errori: [], conflitti: [] }); // un altro controllo è già in corso: non si sovrappone
  c.put("controllo-in-corso", "1", 240);
  try { return controlloInterno_(); } finally { c.remove("controllo-in-corso"); }
}
function controlloInterno_() {
  const cfg = leggi_("ical", {}), imp = cfg.imp || {};
  const prima = leggi_("ical-eventi", []);
  let eventi = [], errori = [];
  Object.keys(imp).forEach(room => (imp[room] || []).forEach(c => {
    try {
      const url = String(c.u || "").replace(/^webcal:/i, "https:");
      if (!/^https:\/\//i.test(url)) throw new Error("indirizzo non valido");
      const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
      if (r.getResponseCode() !== 200) throw new Error("HTTP " + r.getResponseCode());
      leggiIcs_(r.getContentText(), fmtGiorno_).filter(ev => !bloccoAirbnb_({ canale: c.n, titolo: ev.titolo })).forEach(ev => eventi.push({ room: room, canale: c.n, uid: ev.uid || (ev.ci + "_" + ev.co), ci: ev.ci, co: ev.co, titolo: ev.titolo || "" }));
    } catch (err) {
      errori.push({ room: room, canale: c.n, errore: String(err.message || err) });
      prima.filter(e => (e.da || e.room) === room && e.canale === c.n).forEach(e => eventi.push(e)); // se il portale non risponde tengo l'ultimo stato noto
    }
  }));
  assegnaGruppi_(eventi, prima, cfg.gruppi || {}, nostre_());
  eventi.sort((a, b) => (a.room + a.canale + a.ci + a.uid).localeCompare(b.room + b.canale + b.ci + b.uid));
  if (JSON.stringify(eventi) !== JSON.stringify(prima)) scrivi_("ical-eventi", eventi);

  const oggi = Utilities.formatDate(new Date(), FUSO, "yyyy-MM-dd"), extra = [];
  avvisiEventi_(imp, prima, eventi, errori, oggi, leggi_("mail-auto", {}));

  const conflitti = trovaConflitti_(nostre_(), eventi);
  avvisa_(conflitti);
  try { aggiornaPosta_(); } catch (err) { extra.push({ room: "", canale: "Posta", errore: String(err.message || err) }); }
  try { decisioni_(leggi_("mail-auto", {})); } catch (err) { extra.push({ room: "", canale: "Mail di stato", errore: String(err.message || err) }); }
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
  const k = e => e.room + "|" + e.canale + "|" + e.uid, p = e => (e.da || e.room) + "|" + e.canale;
  const prec = {}, ora = {};
  prima.forEach(e => prec[k(e)] = 1); eventi.forEach(e => ora[k(e)] = 1);
  const righe = [], f = d => d.split("-").reverse().join("/");
  eventi.forEach(e => { if (!prec[k(e)] && !chiusura_(e) && !bloccoAirbnb_(e) && giaNote.indexOf(p(e)) >= 0 && e.co >= oggi && alert_("prenotazione", "Nuova prenotazione da " + e.canale, e.room + ": " + e.ci + " → " + e.co, k(e))) righe.push("• NUOVA da " + e.canale + " - " + e.room + ": " + f(e.ci) + " → " + f(e.co)); });
  prima.forEach(e => { if (!ora[k(e)] && !chiusura_(e) && !bloccoAirbnb_(e) && giaNote.indexOf(p(e)) >= 0 && e.co >= oggi && alert_("annullata", "Prenotazione tolta da " + e.canale, e.room + ": " + e.ci + " → " + e.co, k(e) + "|" + e.ci)) righe.push("• TOLTA da " + e.canale + " - " + e.room + ": " + f(e.ci) + " → " + f(e.co)); });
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
      "Due prenotazioni si sovrappongono nello stesso appartamento:\n\n" + nuovi.map(c => "• " + c.testo).join("\n") +
      "\n\nCancella o sposta una delle due dal portale interessato prima possibile.");
  }
  props.setProperty("noti", JSON.stringify(conflitti.map(c => c.chiave)));
}

/* ---------- richieste web: feed .ics e controllo immediato ---------- */
function doGet(e) {
  const p = e.parameter || {};
  if (p.room) p.room = stanzaAttuale_(p.room);
  if (p.action === "coupon") return coupon_(p); // pubblico: verifica di un codice
  if (p.action === "disp") { // pubblico: solo date occupate, nessun dato personale
    const oggi = Utilities.formatDate(new Date(), FUSO, "yyyy-MM-dd");
    const cm = leggi_("camere", {}), ev = leggi_("ical-eventi", []), pn = nostre_(), me = String(p.room || ""), altri = {};
    const dal = r => occupati_(pn, ev, r).filter(o => o.co >= oggi).sort((a, b) => a.ci.localeCompare(b.ci)), minN = r => +((cm[r] || {}).minNotti) || 1;
    (leggi_("ical", {}).stanze || []).forEach(r => { if (r !== me) altri[r] = { occ: dal(r), min: minN(r) }; });
    return json_({ ok: true, oggi: oggi, occupati: dal(me), room: me, minNotti: minN(me), altri: altri });
  }
  if (p.action === "feed") {
    if (!ok_(p.tok, "TOKEN")) return ContentService.createTextOutput("non autorizzato");
    const ora = Utilities.formatDate(new Date(), "UTC", "yyyyMMdd'T'HHmmss'Z'"), ieri = giornoPiu_(Utilities.formatDate(new Date(), FUSO, "yyyy-MM-dd"), -1);
    const membri = (leggi_("ical", {}).gruppi || {})[p.room || ""], tutte = unisci_(nostre_(), leggi_("ical-eventi", []));
    return ContentService.createTextOutput(membri ? creaIcsGruppo_(tutte, membri, p.room, ora, ieri) : creaIcs_(tutte, p.room || "", p.excl || "", ora, ieri))
      .setMimeType(ContentService.MimeType.ICAL);
  }
  if (!ok_(p.app, "CODICE_APP")) return json_({ ok: false, errore: "non autorizzato" });
  if (p.action === "sync") {
    try { return json_({ ok: true, stato: controllo() }); }
    catch (err) { return json_({ ok: false, errore: String(err.message || err) }); }
  }
  return json_({ ok: true });
}
// Se un appartamento è stato rinominato in ALMA, i vecchi link (calendari sui portali, modulo di richiesta) puntano al nome attuale
function stanzaAttuale_(nome) {
  nome = String(nome || ""); if (!nome) return nome;
  const al = leggi_("ical", {}).alias || {};
  return Object.prototype.hasOwnProperty.call(al, nome) ? String(al[nome]) : nome;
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
    .replace(/\{partenza\}/g, f(b.co)).replace(/\{notti\}/g, String(notti)).replace(/\{ospiti\}/g, String(b.n || ""))
    .replace(/\{coupon\}/g, b.coupon ? "\nCoupon applicato: " + descCoupon_(b.coupon) + " (" + b.coupon.codice + ")." : "");
}

// Quali mail automatiche vanno inviate adesso (solo prenotazioni nostre, confermate, con email dell'ospite).
// conferma: solo prenotazioni create dopo l'attivazione; promemoria: N giorni prima dall'ora 9; grazie: il giorno della partenza dall'ora 12.
function dovute_(cfg, pren, log, oggi, ora) {
  const fatti = {}; log.forEach(l => fatti[l.id] = 1);
  const out = [], c = cfg.conferma, p = cfg.promemoria, g = cfg.grazie;
  const aggiungi = (id, tipo, b, m) => { if (!fatti[id]) out.push({ id: id, tipo: tipo, b: b, m: m }); };
  pren.forEach(b => {
    if (b.src === "ical" || b.status !== "Confermata" || !b.ci || !b.co || !/^\S+@\S+\.\S+$/.test(String(b.mail || "").trim())) return;
    if (c && c.on && b.co >= oggi && /^[0-9a-z]{8}$/.test(b.id) && parseInt(b.id, 36) >= Date.parse(c.da || "") && !fatti["decisione:" + b.id + ":Confermata"]) aggiungi("conferma:" + b.id, "conferma", b, c);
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
    if (a.room === b.room && a.ci < b.co && b.ci < a.co && !chiusura_(a) && !chiusura_(b)) {
      const k = [a.id, b.id].sort();
      out.push({ chiave: a.room + "|" + k[0] + "|" + k[1],
        testo: a.room + ": " + (a.guest || a.chan) + " (" + a.chan + ", " + a.ci + " → " + a.co + ") e " + (b.guest || b.chan) + " (" + b.chan + ", " + b.ci + " → " + b.co + ")" });
    }
  }
  return out;
}

// Un evento per ogni prenotazione non annullata dell’appartamento. Niente nomi ospiti: ai portali basta "Non disponibile".
// "excl": non rimanda a un portale le sue stesse prenotazioni.
// "vuoto": giorno passato usato come segnaposto se l’appartamento non ha prenotazioni (alcuni portali rifiutano un calendario senza eventi)
function creaIcs_(pren, room, excl, ora, vuoto) {
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ALMA ProFile Manager//IT", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:ALMA " + room];
  pren.filter(b => b.room === room && b.status !== "Annullata" && b.ci && b.co &&
      (!excl || String(b.chan).toLowerCase() !== String(excl).toLowerCase()))
    .forEach(b => L.push("BEGIN:VEVENT", "UID:" + b.id + "@alma-domus", "DTSTAMP:" + ora,
      "DTSTART;VALUE=DATE:" + b.ci.replace(/-/g, ""), "DTEND;VALUE=DATE:" + b.co.replace(/-/g, ""),
      "SUMMARY:Non disponibile", "TRANSP:OPAQUE", "END:VEVENT"));
  if (vuoto && L.indexOf("BEGIN:VEVENT") < 0)
    L.push("BEGIN:VEVENT", "UID:segnaposto-" + room.replace(/[^A-Za-z0-9]+/g, "") + "@alma-domus", "DTSTAMP:" + ora,
      "DTSTART;VALUE=DATE:" + vuoto.replace(/-/g, ""), "DTEND;VALUE=DATE:" + giornoDopo_(vuoto).replace(/-/g, ""),
      "SUMMARY:Calendario ALMA (nessuna prenotazione)", "TRANSP:TRANSPARENT", "END:VEVENT");
  L.push("END:VCALENDAR");
  return L.join("\r\n") + "\r\n";
}

// Appartamenti uguali sullo stesso annuncio (es. "Appartamenti 2 e 3"): il calendario del gruppo blocca una notte
// solo quando TUTTI gli appartamenti del gruppo sono occupate (da chiunque, portale compreso).
function creaIcsGruppo_(pren, membri, nome, ora, vuoto) {
  const att = pren.filter(b => membri.indexOf(b.room) >= 0 && b.status !== "Annullata" && b.ci && b.co);
  const per = membri.map(m => { const set = {}; att.filter(b => b.room === m).forEach(b => { for (let d = b.ci, n = 0; d < b.co && n < 800; d = giornoDopo_(d), n++) set[d] = 1; }); return set; });
  const piene = Object.keys(per[0] || {}).filter(d => per.every(x => x[d])).sort(), ev = [];
  piene.forEach(d => { const l = ev[ev.length - 1]; if (l && l.co === d) l.co = giornoDopo_(d); else ev.push({ ci: d, co: giornoDopo_(d) }); });
  return creaIcs_(ev.map(e => ({ id: "gruppo-" + String(nome).replace(/[^A-Za-z0-9]+/g, "") + "-" + e.ci, room: nome, ci: e.ci, co: e.co, status: "Confermata", chan: "" })), nome, "", ora, vuoto);
}

// Le prenotazioni di un annuncio condiviso (es. Airbnb "Appartamenti 2 e 3") vengono assegnate a un appartamento del gruppo:
// resta quella già assegnata se è ancora libera, altrimenti la prima libera. Se non ce n'è una libera finisce
// nella prima (e compare l'avviso di sovrapposizione).
function assegnaGruppi_(eventi, prima, gruppi, fissi) {
  const occ = fissi.filter(b => b.status !== "Annullata" && b.ci && b.co).map(b => ({ room: b.room, ci: b.ci, co: b.co }));
  const libera = (m, e) => !occ.some(o => o.room === m && e.ci < o.co && o.ci < e.co);
  const gr = eventi.filter(e => gruppi[e.room]);
  eventi.filter(e => !gruppi[e.room]).forEach(e => occ.push({ room: e.room, ci: e.ci, co: e.co }));
  const nuovi = [];
  gr.forEach(e => {
    const pr = prima.find(x => x.da === e.room && x.canale === e.canale && x.uid === e.uid);
    if (pr && gruppi[e.room].indexOf(pr.room) >= 0 && libera(pr.room, e)) { e.da = e.room; e.room = pr.room; occ.push({ room: pr.room, ci: e.ci, co: e.co }); }
    else nuovi.push(e);
  });
  nuovi.sort((a, b) => a.ci.localeCompare(b.ci)).forEach(e => {
    const g = e.room, m = gruppi[g].find(x => libera(x, e)) || gruppi[g][0];
    e.da = g; e.room = m; occ.push({ room: m, ci: e.ci, co: e.co });
  });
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

/* ---------- prezzi automatici ----------
 * ALMA calcola i prezzi di ogni appartamento per i prossimi giorni (periodo, weekend, media dei competitor, % e soglie di ogni portale)
 * e li manda al channel manager, che li pubblica su Airbnb, Booking ecc.
 * Documenti Firestore: prezzi-auto (regole, scritte da ALMA), prezzi-comp (competitor, scritti da ALMA),
 * prezzi-inviati (cosa è già stato mandato), prezzi-stato e prezzi-log (scritti qui).
 * Segreti nelle Proprietà dello script: SMOOBU_KEY e SMOOBU_SECRET (collegamento Smoobu) oppure PREZZI_WEBHOOK
 * (+ PREZZI_WEBHOOK_TOKEN, facoltativo) per il collegamento generico.
 * Attivazione: esegui "attivaPrezzi" (controllo ogni 6 ore). In ALMA > Prezzi automatici scegli Spento / Prova / Attivo. */
/* PREZZI-MOTORE inizio: identico in index.html e in alma-server-apps-script.gs, non modificarlo in un solo file */
const PZ_COMUNE = "_";
const pzNum = v => (v === "" || v === null || v === undefined || isNaN(+v)) ? null : +v;
const pzPiu = (g, n) => { const d = new Date(g + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const pzDow = g => new Date(g + "T12:00:00Z").getUTCDay();
const pzTondo = (x, passo) => { const p = pzNum(passo); return p > 0 ? Math.round(x / p) * p : Math.round(x * 100) / 100; };
function pzMedia(elenco, room, g, minN){
  const v = (elenco || []).filter(c => c && +c.prezzo > 0 && c.da && c.da <= g && g <= (c.a || c.da) && (!c.camere || !c.camere.length || c.camere.indexOf(room) >= 0)).map(c => +c.prezzo);
  if (!v.length || v.length < Math.max(1, +minN || 1)) return null;
  return { media: v.reduce((a, b) => a + b, 0) / v.length, n: v.length };
}
const pzGiorniN = (da, a) => Math.max(1, Math.round((new Date((a || da) + "T12:00:00Z") - new Date(da + "T12:00:00Z")) / 864e5) + 1);
/* Indice di mercato: per ogni struttura, quanto il prezzo del giorno si discosta dal suo prezzo medio (pesato sui giorni rilevati); poi media tra strutture.
   Servono almeno 2 rilevazioni per struttura, altrimenti non si può misurare nessuna variazione. */
function pzIndice(elenco, room, g, minN){
  const per = {};
  (elenco || []).filter(c => c && +c.prezzo > 0 && c.da && (!c.camere || !c.camere.length || c.camere.indexOf(room) >= 0)).forEach(c => { const k = String(c.nome || "").trim().toLowerCase(); (per[k] = per[k] || []).push(c); });
  const v = [];
  Object.keys(per).forEach(k => {
    const l = per[k]; if (l.length < 2) return;
    let s = 0, n = 0; l.forEach(c => { const d = pzGiorniN(c.da, c.a); s += +c.prezzo * d; n += d; });
    const base = s / n, oggi = l.filter(c => c.da <= g && g <= (c.a || c.da));
    if (!oggi.length || !(base > 0)) return;
    v.push(oggi.reduce((a, c) => a + +c.prezzo, 0) / oggi.length / base - 1);
  });
  if (!v.length || v.length < Math.max(1, +minN || 1)) return null;
  return { idx: v.reduce((a, b) => a + b, 0) / v.length, n: v.length };
}
/* Giorni speciali: festività nazionali (Pasqua e Pasquetta calcolate), più le date extra scelte da te. Festivo = notte di una festività, prefestivo = notte della vigilia. */
const PZ_FISSE = ["01-01", "01-06", "04-25", "05-01", "06-02", "08-15", "11-01", "12-08", "12-25", "12-26"];
function pzPasqua(y){
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), gg = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - gg + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, mm = Math.floor((a + 11 * h + 22 * l) / 451);
  const mese = Math.floor((h + l - 7 * mm + 114) / 31), giorno = ((h + l - 7 * mm + 114) % 31) + 1;
  return y + "-" + ("0" + mese).slice(-2) + "-" + ("0" + giorno).slice(-2);
}
function pzFesta(cfg, g){
  const p = pzPasqua(+g.slice(0, 4));
  return PZ_FISSE.indexOf(g.slice(5)) >= 0 || g === p || g === pzPiu(p, 1) || (cfg.extra || []).indexOf(g) >= 0;
}
/* Vale una sola voce: festivo, poi prefestivo, poi weekend (venerdì e sabato) */
function pzTipoGiorno(cfg, g){
  const fe = pzNum(cfg.festivo) || 0, pre = pzNum(cfg.prefestivo) || 0, we = pzNum(cfg.weekend) || 0, dw = pzDow(g);
  if (fe && pzFesta(cfg, g)) return { tipo: "festivo", pct: fe };
  if (pre && pzFesta(cfg, pzPiu(g, 1))) return { tipo: "prefestivo", pct: pre };
  if (we && (dw === 5 || dw === 6)) return { tipo: "weekend", pct: we };
  return { tipo: "", pct: 0 };
}
function pzPeriodo(cfg, room, g){
  return (cfg.periodi || []).find(p => p && p.da && p.a && p.da <= g && g <= p.a && (!p.camere || !p.camere.length || p.camere.indexOf(room) >= 0)) || null;
}
function pzRiga(cam, canale, uguali){
  const c = cam.canali || {};
  return (uguali ? c[PZ_COMUNE] : (c[canale] || c[PZ_COMUNE])) || {};
}
/* Un giorno, un appartamento: prezzo per ogni portale. Ordine: periodo -> weekend -> competitor -> portale (% e soglie) */
function pzGiorno(cfg, comp, room, g, canali){
  const cam = (cfg.camere || {})[room] || {}, base = pzNum(cam.base), man = pzNum(((cfg.manuali || {})[room] || {})[g]);
  if (!(base > 0) && !(man > 0)) return null;
  const per = pzPeriodo(cfg, room, g);
  let rif = man > 0 ? man : base;
  if (per && !(man > 0)) { const val = pzNum(per.valore) || 0; rif = per.modo === "fisso" ? (val > 0 ? val : base) : base * (1 + val / 100); }
  const tg = man > 0 ? { tipo: "manuale", pct: 0 } : pzTipoGiorno(cfg, g);
  if (tg.pct) rif = rif * (1 + tg.pct / 100);
  const variaz = cfg.modoComp === "variazione", usa = cam.usa !== false && !(man > 0);
  const m = usa && !variaz ? pzMedia((comp || {}).elenco, room, g, cfg.minComp) : null;
  const iv = usa && variaz ? pzIndice((comp || {}).elenco, room, g, cfg.minComp) : null;
  let target = rif;
  if (m) {
    const pe = pzNum(cam.peso), peso = Math.min(100, Math.max(0, pe === null ? 100 : pe));
    target = (m.media * (1 + (pzNum(cam.adegua) || 0) / 100) * peso + rif * (100 - peso)) / 100;
  } else if (iv) {
    const ik = pzNum(cam.inerenza), ine = Math.min(300, Math.max(0, ik === null ? 100 : ik));
    target = base * (1 + ine / 100 * iv.idx);
  }
  const out = { g: g, tipo: tg.tipo, periodo: per ? (per.nome || "") : "", comp: m ? Math.round(m.media * 100) / 100 : null, idx: iv ? Math.round(iv.idx * 1000) / 10 : null, n: m ? m.n : iv ? iv.n : 0, prezzi: {} };
  canali.forEach(ch => {
    const r = pzRiga(cam, ch, cfg.uguali !== false);
    let p = pzTondo(target * (1 + (pzNum(r.pct) || 0) / 100), cfg.arrotonda), lim = "";
    const mn = pzNum(r.min), mx = pzNum(r.max);
    if (mx !== null && p > mx) { p = mx; lim = "max"; }
    if (mn !== null && p < mn) { p = mn; lim = "min"; }
    out.prezzi[ch] = { p: Math.round(p * 100) / 100, lim: lim };
  });
  return out;
}
function pzCalcola(cfg, comp, oggi, canali){
  const giorni = Math.min(400, Math.max(1, Math.floor(+cfg.giorni || 120))), res = {};
  Object.keys(cfg.camere || {}).forEach(room => {
    const l = [];
    for (let i = 0; i < giorni; i++) { const x = pzGiorno(cfg, comp, room, pzPiu(oggi, i), canali); if (x) l.push(x); }
    if (l.length) res[room] = l;
  });
  return res;
}
/* PREZZI-MOTORE fine */

const pzHex_ = bytes => bytes.map(b => ("0" + (b < 0 ? b + 256 : b).toString(16)).slice(-2)).join("");

// Smoobu: richieste firmate HMAC-SHA256 (docs.smoobu.com, "HMAC Authentication")
function smoobuChiama_(metodo, percorso, oggetto) {
  const chiave = seg_("SMOOBU_KEY"), segreto = seg_("SMOOBU_SECRET");
  if (!chiave || !segreto) throw new Error("mancano SMOOBU_KEY e SMOOBU_SECRET nelle Proprietà dello script");
  const corpo = oggetto ? JSON.stringify(oggetto) : "";
  const ts = Utilities.formatDate(new Date(), "UTC", "yyyy-MM-dd'T'HH:mm:ss'Z'"), nonce = Utilities.getUuid();
  const hash = pzHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, corpo, Utilities.Charset.UTF_8));
  const canonica = [metodo, percorso, "", ts, nonce, hash, chiave].join("\n"); // nessun parametro in query nelle chiamate usate qui
  const firma = Utilities.base64Encode(Utilities.computeHmacSha256Signature(canonica, segreto));
  const opz = { method: metodo.toLowerCase(), muteHttpExceptions: true, headers: { "X-API-Key": chiave, "X-Timestamp": ts, "X-Nonce": nonce, "X-Signature": firma } };
  if (oggetto) { opz.contentType = "application/json"; opz.payload = corpo; }
  const r = UrlFetchApp.fetch("https://login.smoobu.com" + percorso, opz), cod = r.getResponseCode();
  let j = null; try { j = JSON.parse(r.getContentText()); } catch (e) {}
  if (cod < 200 || cod >= 300) throw new Error("Smoobu HTTP " + cod + (j && j.detail ? ": " + (typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail)) : ""));
  if (j && j.success === false) throw new Error("Smoobu ha rifiutato i prezzi");
  return j || {};
}

// [{g, p}] -> operazioni Smoobu: un prezzo, con le date raggruppate in intervalli "da:a"
function pzIntervalli_(lista) {
  const per = {};
  lista.slice().sort((a, b) => a.g.localeCompare(b.g)).forEach(x => { (per[x.p] = per[x.p] || []).push(x.g); });
  return Object.keys(per).map(p => {
    const gg = per[p], out = []; let ini = gg[0], prec = gg[0];
    for (let i = 1; i <= gg.length; i++) {
      if (i < gg.length && gg[i] === pzPiu(prec, 1)) { prec = gg[i]; continue; }
      out.push(ini === prec ? ini : ini + ":" + prec);
      ini = gg[i]; prec = gg[i];
    }
    return { dates: out, daily_price: +p };
  });
}

function prezziEsegui_(prova) {
  const cache = CacheService.getScriptCache();
  if (cache.get("pz_run")) return { ok: false, errore: "Un aggiornamento è già in corso, riprova tra poco" };
  cache.put("pz_run", "1", 300);
  try {
    const cfg = leggi_("prezzi-auto", null);
    if (!cfg) return { ok: false, errore: "Prezzi automatici non ancora impostati" };
    const canali = cfg.canaliElenco || [];
    if (!canali.length) return { ok: false, errore: "Apri e salva la scheda Prezzi automatici in ALMA" };
    const oggi = fmtGiorno_(new Date()), comp = leggi_("prezzi-comp", { elenco: [] }), calc = pzCalcola(cfg, comp, oggi, canali);
    const inviati = leggi_("prezzi-inviati", {}), cm = cfg.cm || {}, tipo = cm.tipo || "";
    const rif = canali.indexOf(cm.canaleRif) >= 0 ? cm.canaleRif : canali[0];
    const attivi = canali.filter(c => (cfg.invia || {})[c] !== false);
    const stato = { ts: new Date().toISOString(), prova: !!prova, tipo: tipo, modifiche: 0, inviate: 0, errori: [], note: [], esempi: [] }, log = [];
    const gia = (room, ch, g) => ((inviati[room] || {})[ch] || {})[g];
    const cambi = (room, ch) => calc[room].filter(d => gia(room, ch, d.g) !== d.prezzi[ch].p).map(d => ({ g: d.g, p: d.prezzi[ch].p }));
    const segna = (room, ch, lista) => { const a = (inviati[room] = inviati[room] || {}); const b = (a[ch] = a[ch] || {}); lista.forEach(x => { b[x.g] = x.p; }); };
    const esempi = (room, ch, lista) => lista.slice(0, 3).forEach(x => { if (stato.esempi.length < 8) stato.esempi.push({ room: room, ch: ch, g: x.g, da: gia(room, ch, x.g) === undefined ? null : gia(room, ch, x.g), a: x.p }); });
    const rooms = Object.keys(calc);

    if (!tipo) {
      stato.note.push("Nessun collegamento scelto: i prezzi si vedono in anteprima ma non vengono inviati");
    } else if (tipo === "smoobu") {
      const usati = {}; rooms.forEach(r => { const id = +((cm.map || {})[r]); if (id > 0) usati[id] = (usati[id] || []).concat(r); });
      rooms.forEach(room => {
        const id = +((cm.map || {})[room]);
        if (!(id > 0)) { stato.note.push(room + ": senza ID Smoobu, non inviata"); return; }
        if (usati[id].length > 1) { stato.errori.push(room + ": lo stesso ID Smoobu è usato anche da " + usati[id].filter(x => x !== room).join(", ")); return; }
        const lista = cambi(room, rif); stato.modifiche += lista.length;
        if (!lista.length) return;
        esempi(room, rif, lista);
        if (prova) return;
        try {
          for (let i = 0; i < lista.length; i += 90) {
            const pezzo = lista.slice(i, i + 90);
            smoobuChiama_("POST", "/api/rates", { apartments: [id], operations: pzIntervalli_(pezzo) });
            segna(room, rif, pezzo); stato.inviate += pezzo.length;
          }
          log.push({ t: stato.ts, room: room, ch: "Smoobu (" + rif + ")", n: lista.length, da: lista[0].g, a: lista[lista.length - 1].g });
        } catch (err) { stato.errori.push(room + ": " + String(err.message || err)); }
      });
    } else if (tipo === "webhook") {
      const pacco = {}, lista = [];
      rooms.forEach(room => attivi.forEach(ch => {
        const l = cambi(room, ch); if (!l.length) return;
        stato.modifiche += l.length; esempi(room, ch, l);
        pacco[room] = pacco[room] || {}; pacco[room][ch] = {}; l.forEach(x => { pacco[room][ch][x.g] = x.p; });
        lista.push({ room: room, ch: ch, l: l });
      }));
      if (lista.length && !prova) {
        try {
          const url = seg_("PREZZI_WEBHOOK"); if (!/^https:\/\//.test(url)) throw new Error("manca PREZZI_WEBHOOK nelle Proprietà dello script");
          const h = {}; if (seg_("PREZZI_WEBHOOK_TOKEN")) h["X-ALMA-Token"] = seg_("PREZZI_WEBHOOK_TOKEN");
          const r = UrlFetchApp.fetch(url, { method: "post", contentType: "application/json", headers: h, payload: JSON.stringify({ evento: "prezzi", ts: stato.ts, valuta: "EUR", prezzi: pacco }), muteHttpExceptions: true });
          if (r.getResponseCode() < 200 || r.getResponseCode() >= 300) throw new Error("webhook HTTP " + r.getResponseCode());
          lista.forEach(x => { segna(x.room, x.ch, x.l); stato.inviate += x.l.length; log.push({ t: stato.ts, room: x.room, ch: x.ch, n: x.l.length, da: x.l[0].g, a: x.l[x.l.length - 1].g }); });
        } catch (err) { stato.errori.push(String(err.message || err)); }
      }
    }
    if (!prova) {
      Object.keys(inviati).forEach(r => Object.keys(inviati[r]).forEach(c => Object.keys(inviati[r][c]).forEach(g => { if (g < oggi) delete inviati[r][c][g]; })));
      scrivi_("prezzi-inviati", inviati);
      if (log.length) { const l = leggi_("prezzi-log", []); log.reverse().forEach(v => l.unshift(v)); scrivi_("prezzi-log", l.slice(0, 100)); }
    }
    scrivi_("prezzi-stato", stato);
    return { ok: true, stato: stato };
  } finally { cache.remove("pz_run"); }
}

// Controllo automatico (ogni 6 ore): Spento = non fa nulla, Prova = calcola senza inviare, Attivo = invia le variazioni
function prezziAggiorna() {
  const cfg = leggi_("prezzi-auto", null);
  if (!cfg || (cfg.modo !== "prova" && cfg.modo !== "attivo")) return;
  const oggi = fmtGiorno_(new Date());
  try {
    const r = prezziEsegui_(cfg.modo !== "attivo");
    const err = r.ok ? (r.stato.errori[0] || "") : r.errore;
    if (err) alert_("prezzi", "Aggiornamento prezzi non riuscito", err, oggi + err.slice(0, 40));
  } catch (e) { alert_("prezzi", "Aggiornamento prezzi non riuscito", String(e.message || e), oggi + "x"); }
}
function attivaPrezzi() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "prezziAggiorna").forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("prezziAggiorna").timeBased().everyHours(6).create();
}

// Azioni dall'app (richiedono CODICE_APP): prezzi-ora, prezzi-verifica, prezzi-reset
function prezziAzione_(b) {
  if (b.azione === "prezzi-ora") {
    const cfg = leggi_("prezzi-auto", {}), prova = b.prova === true || cfg.modo !== "attivo";
    return json_(prezziEsegui_(prova));
  }
  if (b.azione === "prezzi-reset") { scrivi_("prezzi-inviati", {}); return json_({ ok: true }); }
  if (b.azione === "prezzi-verifica") {
    const out = { ok: true, smoobu: { chiavi: !!(seg_("SMOOBU_KEY") && seg_("SMOOBU_SECRET")) }, webhook: /^https:\/\//.test(seg_("PREZZI_WEBHOOK")) };
    if (out.smoobu.chiavi) {
      try { out.smoobu.appartamenti = (smoobuChiama_("GET", "/api/apartments").apartments || []).map(a => ({ id: a.id, nome: a.name })); }
      catch (err) { out.smoobu.errore = String(err.message || err); }
    }
    return json_(out);
  }
  return null;
}

/* ---------- promemoria mensile dei prezzi ----------
 * L'ultimo giorno di ogni mese compare un avviso nella scheda Mail di ALMA e arriva una mail: è ora di rifare
 * il foglio ALMA-Prezzi-Stagionali per i prossimi 4 mesi. Attivazione: esegui una volta "attivaPromemoriaPrezzi". */
function promemoriaPrezzi(adesso) {
  const oggi = adesso instanceof Date ? adesso : new Date();
  if (Utilities.formatDate(new Date(oggi.getTime() + 864e5), FUSO, "d") !== "1") return false; // solo l'ultimo giorno del mese
  const mese = Utilities.formatDate(oggi, FUSO, "yyyy-MM");
  const testo = "È fine mese: apri il foglio ALMA-Prezzi-Stagionali, metti come data di inizio il primo giorno del mese prossimo, controlla le impostazioni e copia i nuovi prezzi in ALMA, Booking e Airbnb.";
  const nuovo = alert_("prezzi-mese", "Rifai i prezzi dei prossimi 4 mesi", testo, mese);
  if (nuovo) GmailApp.sendEmail(EMAIL, "ALMA: è ora di aggiornare i prezzi", testo);
  return !!nuovo;
}
function attivaPromemoriaPrezzi() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "promemoriaPrezzi").forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("promemoriaPrezzi").timeBased().everyDays(1).atHour(8).inTimezone(FUSO).create();
}
