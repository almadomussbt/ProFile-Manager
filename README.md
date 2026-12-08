# ALMA ProFile Manager

Gestionale del B&B: prenotazioni, camere, contabilità, mail e account.
L'app è un unico file (`index.html`) e funziona direttamente nel browser.

## File del progetto

- `index.html`: l'app completa.
- `alma-backup-apps-script.gs`: script da incollare su script.google.com. Riceve il backup giornaliero, lo manda per mail e lo salva su Google Drive.
- `richiesta.html`: modulo pubblico con cui l'ospite chiede una prenotazione (un link per camera, generati in Prenotazioni).
- `cloudflare-worker-ical.js`: (facoltativo) proxy gratuito che dà ai portali un indirizzo diretto che finisce con .ics, se Airbnb rifiuta i link di Google. Istruzioni in testa al file.
- `alma-server-apps-script.gs`: secondo script Google (calendari iCal, posta, avvisi e mail automatiche). Sostituisce il vecchio `alma-ical-apps-script.gs`. Istruzioni in testa al file.
- `firebase.json`: serve solo se pubblichi con Firebase Hosting.
- `README.md`: queste note.

## Pubblicazione

**GitHub Pages**: Settings > Pages > Source: "Deploy from a branch" > branch `main`, cartella `/ (root)`.
Con un account gratuito il repository deve essere pubblico.

**Firebase Hosting**: `firebase login`, poi `firebase init hosting` (cartella pubblica: `.`, senza riscrittura a pagina singola) e `firebase deploy`.

## Dati

I dati sono salvati su Firestore (collezione `alma`, un documento per ogni sezione) e tenuti anche nel browser come copia per l'uso senza connessione.
Per attivarlo incolla il blocco `firebaseConfig` in fondo a `index.html`. Finché i valori sono `INCOLLA_...` l'app lavora solo in locale.
Al primo accesso i dati già presenti sul dispositivo vengono caricati online: fai il primo accesso dal dispositivo che ha i dati veri.
Le regole di Firestore vanno impostate dalla console (solo la mail dell'amministratore).
Gestore > Backup resta utile come copia di sicurezza.

## Backup giornaliero (Google Apps Script)

I passaggi sono scritti in testa a `alma-backup-apps-script.gs`.
Poi, in app: Gestore > Backup, incolla l'indirizzo `/exec` e il codice di sicurezza, spunta il backup giornaliero.
L'invio automatico funziona solo dopo la pubblicazione, non dentro l'anteprima di Claude.

## Server: calendari iCal, mail e avvisi

Lo script `alma-server-apps-script.gs` gira sui server Google, anche con ALMA chiusa. Si collega in Gestore > Calendari iCal > Collegamento (indirizzo `/exec` + due codici diversi: TOKEN per i calendari, CODICE_APP per ALMA). Ogni 5 minuti:
- legge i calendari dei portali (Booking, Airbnb ecc.) e li salva su Firestore: ALMA li mostra come prenotazioni "(iCal)";
- se due prenotazioni si sovrappongono nella stessa camera, ALMA mostra un avviso rosso e arriva una mail;
- legge la posta Gmail non letta con etichetta "ALMA" (filtro Gmail sui messaggi dei portali) o degli ospiti con prenotazione;
- invia le mail automatiche attivate (conferma, promemoria, ringraziamento).
Pubblica anche un calendario .ics per camera (da incollare sui portali), costruito al momento. Ogni portale riceve un link che esclude le sue stesse prenotazioni; i nomi degli ospiti non vengono mai inviati. Le prenotazioni dei portali non si modificano in ALMA.
La chiave dell'account di servizio, il TOKEN e il CODICE_APP stanno solo nelle Proprietà dello script (Impostazioni progetto): non vanno mai nel codice né nel repository. Per aggiornare lo script basta incollare il nuovo codice sopra il vecchio.

### Camere uguali sullo stesso annuncio

In Calendari iCal > "Camere uguali sullo stesso annuncio" si crea un gruppo (es. Camere 2 e 3). Il calendario del gruppo blocca una notte solo quando tutte le camere del gruppo sono occupate; le prenotazioni importate dal portale per il gruppo vengono assegnate alla prima camera libera (e spostate se quella camera si occupa).

## Coupon

Gestore > Coupon: percentuale, sconto in euro o soggiorno gratuito (con limite di notti opzionale), per le camere scelte, con scadenza opzionale. "Quanti coupon": un solo codice utilizzabile N volte, oppure N codici diversi monouso. Ogni coupon ha codice, link diretto e QR code (scaricabile in PNG). Il link apre il modulo di richiesta con il coupon già inserito; se il coupon vale per più camere l'ospite sceglie la camera.
L'uso viene conteggiato alla richiesta e liberato se la richiesta viene annullata. L'importo indicativo compare solo se per la camera è impostato il prezzo "Interno (sito)" in Camere. Verifica: nella stessa scheda (codice scritto o QR scansionato) e, da remoto, dal modulo dell'ospite. Il coupon si può usare anche nelle prenotazioni inserite a mano (campo "Codice coupon" nel modulo): l'uso si registra sullo script, si libera se la prenotazione viene annullata o eliminata e si riprende se viene ripristinata; l'importo indicativo usa il prezzo del canale della prenotazione (se manca, quello "Sito"). I dati: `coupon` (creati da ALMA) e `coupon-usi` (scritto solo dallo script).

## Richieste di prenotazione dal modulo

In Prenotazioni > "Link per richiedere una prenotazione" ci sono tre link (uno per camera). L'ospite compila `richiesta.html`; lo script salva la richiesta come "In attesa" (blocca subito le date, anche sui portali), ti manda una mail e un avviso in ALMA. In Prenotazioni scegli Conferma o Annulla: lo script scrive all'ospite e manda una copia a te.
Controlli contro lo spam: campo trappola, tempo minimo di compilazione, massimo 3 richieste/ora per email e 40/ora in totale, date verificate sul server. Il modulo raccoglie il consenso al trattamento dei dati.
Anche per le prenotazioni inserite in ALMA arriva l'avviso a te, e passando a Confermata/Annullata partono le mail a ospite e a te (si disattiva in Mail > Automatiche). I testi si modificano lì.

## Mail

Gestore > Mail: posta in arrivo (rispondi, segna come letta, apri in Gmail), avvisi (sovrapposizioni, nuove prenotazioni dai portali, errori), scrivi una mail, registro delle inviate, mail automatiche con modelli modificabili ({nome} {camera} {arrivo} {partenza} {notti}).
Quando c'è qualcosa da leggere la scheda Mail diventa rossa con un numero, e lo stesso numero compare nella voce Mail del menu. Gmail gratuito: circa 100 destinatari al giorno.

## Da fare

- Calendario nella Contabilità, Resoconti, Fatturazione, Ricevute.
