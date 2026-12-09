/**
 * ALMA - ricezione del backup giornaliero
 *
 * 1) Apri script.google.com e crea un nuovo progetto, poi incolla questo codice.
 * 2) Cambia EMAIL qui sotto. Il codice segreto (TOKEN) NON si scrive nel codice: Impostazioni progetto (ingranaggio) >
 *    Proprietà dello script > Aggiungi proprietà: nome TOKEN, valore un codice lungo e segreto a tua scelta.
 * 3) Esegui una volta la funzione "controlloGiornaliero" e accetta le autorizzazioni.
 * 4) Distribuisci > Nuova distribuzione > App web
 *      Esegui come: Me
 *      Chi ha accesso: Chiunque
 *    Copia l'indirizzo che finisce con /exec.
 * 5) Nell'app ALMA: Gestore > Backup, incolla l'indirizzo e il codice (TOKEN).
 * 6) Orologio (trigger) > Aggiungi trigger > controlloGiornaliero >
 *    Basato sul tempo > Timer giornaliero > scegli una fascia serale.
 *    Se in giornata non è arrivato nessun backup, ricevi una mail di avviso.
 *
 * Dopo ogni modifica al codice: Distribuisci > Gestisci distribuzioni > matita >
 * Versione: "Nuova versione" > Distribuisci. L'indirizzo /exec resta lo stesso.
 */

const EMAIL = "tuoindirizzo@gmail.com";
const token_ = () => PropertiesService.getScriptProperties().getProperty("TOKEN") || ""; // il codice sta nelle Proprietà dello script
const CARTELLA = "ALMA Backup"; // cartella su Google Drive, creata se manca
const FUSO = "Europe/Rome";
const NOME_MITTENTE = "ALMA DOMUS"; // nome che il cliente vede come mittente

function oggi_() {
  return Utilities.formatDate(new Date(), FUSO, "yyyy-MM-dd");
}

// Riceve il backup inviato dall'app
function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (!token_() || body.token !== token_()) return ContentService.createTextOutput("non autorizzato");
    if (body.azione === "mail") return inviaMail_(body); // ponte mail verso i clienti

    const nome = "alma-backup-" + oggi_() + ".json";
    const contenuto = JSON.stringify({ app: body.app, creato: body.creato, dati: body.dati }, null, 2);
    const blob = Utilities.newBlob(contenuto, "application/json", nome);

    // 1) copia per mail
    GmailApp.sendEmail(EMAIL, "ALMA backup " + oggi_(),
      "In allegato il backup di ALMA del " + oggi_() + ".", { attachments: [blob] });

    // 2) copia su Drive
    const it = DriveApp.getFoldersByName(CARTELLA);
    const cartella = it.hasNext() ? it.next() : DriveApp.createFolder(CARTELLA);
    cartella.createFile(blob);

    PropertiesService.getScriptProperties().setProperty("ultimo", oggi_());
    return ContentService.createTextOutput("ok");
  } catch (err) {
    return ContentService.createTextOutput("errore");
  }
}

// Ponte mail: invia UNA mail a un cliente (campi: a, oggetto, testo)
function inviaMail_(b) {
  const dest = String(b.a || "").trim();
  if (!/^\S+@\S+\.\S+$/.test(dest)) return ContentService.createTextOutput("destinatario non valido");
  GmailApp.sendEmail(dest, String(b.oggetto || "").slice(0, 200), String(b.testo || ""),
    { name: NOME_MITTENTE, replyTo: EMAIL });
  return ContentService.createTextOutput("ok");
}

// Da collegare a un trigger giornaliero: avvisa se oggi non è arrivato nessun backup
function controlloGiornaliero() {
  if (PropertiesService.getScriptProperties().getProperty("ultimo") !== oggi_()) {
    GmailApp.sendEmail(EMAIL, "ALMA: oggi nessun backup ricevuto",
      "Apri l'app ALMA per eseguire il backup.");
  }
}
