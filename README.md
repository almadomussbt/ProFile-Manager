# ALMA ProFile Manager

Gestionale del B&B: prenotazioni, camere, contabilità, mail e account.
L'app è un unico file (`index.html`) e funziona direttamente nel browser.

## File del progetto

- `index.html`: l'app completa.
- `alma-backup-apps-script.gs`: script da incollare su script.google.com. Riceve il backup giornaliero, lo manda per mail e lo salva su Google Drive.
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
La chiave dell'account di servizio resta solo nelle Proprietà dello script: non va mai nel repository. Nemmeno i due codici.

## Mail

Gestore > Mail: posta in arrivo (rispondi, segna come letta, apri in Gmail), avvisi (sovrapposizioni, nuove prenotazioni dai portali, errori), scrivi una mail, registro delle inviate, mail automatiche con modelli modificabili ({nome} {camera} {arrivo} {partenza} {notti}).
Quando c'è qualcosa da leggere la scheda Mail diventa rossa con un numero, e lo stesso numero compare nella voce Mail del menu. Gmail gratuito: circa 100 destinatari al giorno.

## Da fare

- Calendario nella Contabilità, Resoconti, Fatturazione, Ricevute.
