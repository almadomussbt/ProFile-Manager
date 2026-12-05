# ALMA ProFile Manager

Gestionale del B&B: prenotazioni, camere, contabilità, mail e account.
L'app è un unico file (`index.html`) e funziona direttamente nel browser.

## File del progetto

- `index.html`: l'app completa.
- `alma-backup-apps-script.gs`: script da incollare su script.google.com. Riceve il backup giornaliero, lo manda per mail e lo salva su Google Drive.
- `alma-ical-apps-script.gs`: secondo script Google (calendari iCal con Booking, Airbnb ecc.). Istruzioni in testa al file.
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

## Calendari iCal

Gestore > Calendari iCal. Lo script `alma-ical-apps-script.gs` gira sui server Google, anche con ALMA chiusa:
- ogni 5 minuti legge i calendari dei portali (Booking, Airbnb ecc.), li salva su Firestore e ALMA li mostra subito come prenotazioni "(iCal)";
- se due prenotazioni si sovrappongono nella stessa camera, ALMA mostra un avviso rosso e lo script manda una mail;
- pubblica un calendario .ics per camera (da incollare sui portali), costruito al momento dalle prenotazioni di Firestore. Ogni portale riceve un link che esclude le sue stesse prenotazioni; i nomi degli ospiti non vengono mai inviati.
Le prenotazioni dei portali non si modificano in ALMA: si gestiscono sul portale.
La chiave dell'account di servizio resta solo nelle Proprietà dello script: non va mai nel repository.

## Da fare

- Ponte mail verso i clienti.
- Calendario nella Contabilità, Resoconti, Fatturazione, Ricevute.
