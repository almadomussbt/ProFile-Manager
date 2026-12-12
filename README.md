# ALMA ProFile Manager

Gestionale del B&B: prenotazioni, appartamenti, contabilità, mail e account.
L'app è un unico file (`index.html`) e funziona direttamente nel browser.

## File del progetto

- `index.html`: l'app completa.
- `alma-backup-apps-script.gs`: script da incollare su script.google.com. Riceve il backup giornaliero, lo manda per mail e lo salva su Google Drive.
- `richiesta.html`: modulo pubblico con cui l'ospite chiede una prenotazione (un link per appartamento, generati in Prenotazioni): calendario unico per scegliere arrivo e partenza, date occupate o chiuse non selezionabili, notti minime sempre rispettate e, a richiesta, elenco degli altri appartamenti liberi nelle stesse date.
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
- se due prenotazioni si sovrappongono nello stesso appartamento, ALMA mostra un avviso rosso e arriva una mail;
- legge la posta Gmail non letta con etichetta "ALMA" (filtro Gmail sui messaggi dei portali) o degli ospiti con prenotazione;
- invia le mail automatiche attivate (conferma, promemoria, ringraziamento).
Pubblica anche un calendario .ics per appartamento (da incollare sui portali), costruito al momento. Ogni portale riceve un link che esclude le sue stesse prenotazioni; i nomi degli ospiti non vengono mai inviati. Le prenotazioni dei portali non si modificano in ALMA.
Un blocco di più di 90 notti (per esempio un appartamento non ancora in vendita) è trattato come chiusura: blocca le date ma non genera avvisi. Due controlli non partono mai insieme.
La chiave dell'account di servizio, il TOKEN e il CODICE_APP stanno solo nelle Proprietà dello script (Impostazioni progetto): non vanno mai nel codice né nel repository. Per aggiornare lo script basta incollare il nuovo codice sopra il vecchio.

### Appartamenti uguali sullo stesso annuncio

In Calendari iCal > "Appartamenti uguali sullo stesso annuncio" si crea un gruppo (es. Appartamenti 2 e 3). Il calendario del gruppo blocca una notte solo quando tutti gli appartamenti del gruppo sono occupati; le prenotazioni importate dal portale per il gruppo vengono assegnate al primo appartamento libero (e spostate se quello si occupa).

## Disponibilità, prezzi e notti minime

In Gestore > Appartamenti > Disponibilità la griglia mostra il prezzo a notte, l'ospite e l'importo. Più date: su cellulare tieni premuto su una data e tocca le altre; su PC Maiusc + clic per un intervallo, Ctrl + clic per date singole. Dal pannello che compare si inserisce un prezzo (anche per tutti gli appartamenti) o una prenotazione. Il prezzo scelto vale come prezzo fisso della notte anche nel calcolo dei prezzi automatici. Le prenotazioni dei portali si aprono in sola lettura e mostrano il titolo scritto dal portale.
Le notti minime di ogni appartamento si impostano in Appartamenti > Prezzi a notte: il modulo del sito rifiuta le richieste più corte, le prenotazioni inserite in ALMA mostrano un avviso. Sui portali vanno impostate a parte.

## Coupon

Gestore > Coupon: percentuale, sconto in euro o soggiorno gratuito (con limite di notti opzionale), per gli appartamenti scelti, con scadenza opzionale. "Quanti coupon": un solo codice utilizzabile N volte, oppure N codici diversi monouso. Ogni coupon ha codice, link diretto e QR code (scaricabile in PNG). Il link apre il modulo di richiesta con il coupon già inserito; se il coupon vale per più appartamenti l'ospite sceglie l'appartamento.
L'uso viene conteggiato alla richiesta e liberato se la richiesta viene annullata. L'importo indicativo compare solo se per l'appartamento è impostato il prezzo "Interno (sito)" in Appartamenti. Verifica: nella stessa scheda (codice scritto o QR scansionato) e, da remoto, dal modulo dell'ospite. Il coupon si può usare anche nelle prenotazioni inserite a mano (campo "Codice coupon" nel modulo): l'uso si registra sullo script, si libera se la prenotazione viene annullata o eliminata e si riprende se viene ripristinata; l'importo indicativo usa il prezzo del canale della prenotazione (se manca, quello "Sito"). I dati: `coupon` (creati da ALMA) e `coupon-usi` (scritto solo dallo script).

## Richieste di prenotazione dal modulo

In Prenotazioni > "Link per richiedere una prenotazione" ci sono tre link (uno per appartamento). L'ospite compila `richiesta.html`; lo script salva la richiesta come "In attesa" (blocca subito le date, anche sui portali), ti manda una mail e un avviso in ALMA. In Prenotazioni scegli Conferma o Annulla: lo script scrive all'ospite e manda una copia a te.
Controlli contro lo spam: campo trappola, tempo minimo di compilazione, massimo 3 richieste/ora per email e 40/ora in totale, date verificate sul server. Il modulo raccoglie il consenso al trattamento dei dati.
Anche per le prenotazioni inserite in ALMA arriva l'avviso a te, e passando a Confermata/Annullata partono le mail a ospite e a te (si disattiva in Mail > Automatiche). I testi si modificano lì.

## Mail

Gestore > Mail: posta in arrivo (rispondi, segna come letta, apri in Gmail), avvisi (sovrapposizioni, nuove prenotazioni dai portali, errori), scrivi una mail, registro delle inviate, mail automatiche con modelli modificabili ({nome} {camera} {arrivo} {partenza} {notti}).
Quando c'è qualcosa da leggere la scheda Mail diventa rossa con un numero, e lo stesso numero compare nella voce Mail del menu. Gmail gratuito: circa 100 destinatari al giorno.

## Contabilità

Scheda **Gestore > Contabilità**, con sottomenu nel menu laterale: Entrate/Uscite, Ricevute, Fatture, Calcolatrice, Calendario.

- **Entrate/Uscite**: movimenti con data, categoria, importo, pagamento e appartamento; riepilogo per mese, anno o tutto, per tipo e appartamento; totali per categoria; scarico CSV. «Importa da file o testo» carica molti movimenti insieme da un file .txt/.csv/.tsv o da testo incollato (una riga per movimento: data, tipo, categoria, importo, pagamento, appartamento, descrizione; separatore riconosciuto in automatico, anteprima prima di importare, righe già presenti saltate). Per Excel: salva il foglio come CSV. «Importa dalle prenotazioni» aggiunge, una sola volta ciascuna, le prenotazioni confermate con importo (alla data di arrivo).
- **Ricevute**: numerazione progressiva per anno (2026/001), si possono precompilare da una prenotazione, stampa o PDF; a scelta si registrano anche tra le entrate.
- **Fatture**: dati della struttura da Anagrafica, cliente, righe con IVA (prezzi con o senza IVA), scadenza, note; stampa o PDF. «Segna pagata» aggiunge l'incasso alle entrate, «Riapri» lo toglie. È una copia di cortesia: la fattura elettronica va emessa e inviata allo SDI a parte.
- **Calcolatrice**: calcolatrice base e calcolo di scorporo/aggiunta IVA.
- **Calendario**: mese con entrate, uscite, note per ogni giorno, promemoria e scadenze delle fatture; elenco delle prossime scadenze. I promemoria si possono ripetere ogni settimana, 15 giorni, mese, 2, 3 o 6 mesi, anno, oppure in modo personalizzato (ogni N giorni, settimane, mesi o anni; i giorni 29-31 cadono nell’ultimo giorno dei mesi più corti).

Ricevute e fatture, per non contare due volte lo stesso incasso, non creano una nuova entrata se la prenotazione collegata ne ha già una. Stampa/PDF: dal pulsante si apre la stampa del browser, scegli «Salva come PDF».
Documenti Firestore usati: `cont-mov`, `cont-ric`, `cont-fat`, `cont-cal`, `cont-note` (rientrano anche nel backup).

## Sito internet

Due pagine separate, nella stessa cartella dell'app:

- `sito.html`: il sito pubblico (indirizzo da dare agli ospiti).
- `sito-admin.html`: la pagina riservata per modificarlo (stesso account di ProFile Manager). Ha un'anteprima dal vivo; «Salva e pubblica» aggiorna subito il sito pubblico. Non è indicizzata dai motori di ricerca.

Si modificano: nome, colore e stile, apertura con foto, presentazione, appartamenti (testi, dati, prezzo, foto, link di richiesta prenotazione), servizi, galleria, mappa, contatti, piè di pagina e informativa privacy. Le sezioni vuote o disattivate non compaiono.

I contenuti stanno in Firestore, nella raccolta `sito` (`contenuto` e una scheda `i_<id>` per ogni foto, già ridimensionata a max 1600 px). La pagina pubblica li legge senza SDK, via REST, e salva le foto nel browser del visitatore. Niente cookie e niente servizi esterni, tranne la mappa di Google, che si carica solo se il visitatore preme «Mostra la mappa».

**Regole di Firestore da aggiungere (una volta, dalla console, dentro `match /databases/{database}/documents`)**, lasciando le regole già presenti:

```
match /sito/{doc} {
  allow read: if true;
  allow write: if request.auth != null && request.auth.token.email == "info.almadomus@gmail.com";
}
```

Se la chiave API del progetto è limitata a certi domini, aggiungi anche quello del sito pubblico.

## Privacy, cookie e font (sito pubblico)

- **Font nel repository**: cartella `fonts/` (Inter e Fraunces, licenza SIL OFL, testo in `fonts/LICENSE-FONTS.txt`). Il sito non carica font da Google Fonts né da altri servizi.
- **Nessun cookie di profilazione né statistiche.** Il sito salva sul dispositivo solo dati tecnici (testi e foto già scaricati, per velocità): non serve il consenso. Una politica di sicurezza (CSP) impedisce al sito di contattare servizi diversi da quelli previsti: i contenuti da Firestore e, solo dopo il consenso, la mappa di Google.
- **Mappa di Google**: si carica solo dopo «Acconsento e mostra la mappa» (con la possibilità di ricordare la scelta). Il consenso si può revocare da `privacy.html`, sezione Cookie.
- **`privacy.html`**: informativa privacy (artt. 13-14 GDPR) e cookie, già scritta e compilata da sola con i dati del titolare inseriti in `sito-admin.html` > «Dati legali…». Se scrivi un testo personalizzato in quella scheda, sostituisce il modello.
- **Modulo di richiesta (`richiesta.html`)**: invece del «consenso» c'è la presa visione dell'informativa, con il link a `privacy.html` (la base giuridica è la richiesta dell'ospite, non il consenso). Il campo inviato allo script resta `consenso`.
- **Piè di pagina del sito**: titolare, sede, P.IVA, CIN, CIR, PEC e link «Privacy e cookie». L'editor avvisa se mancano i dati obbligatori.
- `firebase.json`: font con cache lunga e intestazioni di sicurezza; `sito-admin.html` non indicizzabile.

**Da verificare tu (o con il commercialista/consulente privacy)**: i tempi di conservazione scritti nell'informativa (12 mesi per le richieste non concluse, 10 anni per i documenti contabili), l'elenco dei fornitori, e che il testo corrisponda a come gestisci davvero i dati degli ospiti (Alloggiati Web, imposta di soggiorno, archivio dei documenti). Con Google va accettato il contratto sul trattamento dei dati (DPA) dalle impostazioni di Google Workspace / Firebase.

## Da fare

- Invio delle fatture allo SDI (la Contabilità produce solo copie di cortesia).

## Prezzi automatici

Scheda **Gestore > Prezzi automatici**. ALMA calcola il prezzo a notte di ogni appartamento e lo manda al channel manager.

**Come si calcola il prezzo** (per ogni appartamento, giorno e portale):
1. prezzo base dell'appartamento, cambiato dal **periodo** (percentuale o prezzo fisso) e da una sola voce per notte tra **festivo** (notte di una festività nazionale, Pasqua e Pasquetta comprese, più le date extra che aggiungi), **prefestivo** (notte della vigilia) e **venerdì e sabato**, in questo ordine di priorità;
2. se per quel giorno ci sono **competitor** (rilevati da te, senza API), ci sono due modi:
   - *Variazione percentuale* (predefinito): per ogni struttura si misura di quanto il prezzo del giorno si discosta dal suo prezzo medio, poi si fa la media tra le strutture; il tuo prezzo è `prezzo medio × (1 + inerenza × variazione media)`. Inerenza 100% = segui tutta la variazione, 50% = metà, 0% = prezzo fisso. Servono almeno 2 rilevazioni per struttura, meglio 5 in date diverse (bassa stagione, weekend, ponte, luglio, Ferragosto);
   - *Prezzo medio dei competitor*: si usa la loro media moltiplicata per l'adeguamento scelto (es. -5%); con *peso* sotto 100 il risultato è una miscela tra competitor e prezzo del periodo.
   Nei giorni senza rilevazioni vale il prezzo del periodo;
3. per ogni portale si applica il suo **adeguamento %** e le sue soglie **minimo e massimo**; poi si arrotonda (le soglie non vengono mai superate).
Le regole possono essere uguali per tutti i portali oppure diverse per ciascuno.

**Modi**: *Spento*, *Prova* (calcola e mostra cosa cambierebbe, non invia nulla), *Attivo* (invia le variazioni). Parti sempre da Prova.

**Collegamento ai portali**: Airbnb e Booking non permettono a un singolo host di cambiare i prezzi da programmi propri, serve un channel manager.
- **Smoobu**: nelle Proprietà dello script aggiungi `SMOOBU_KEY` e `SMOOBU_SECRET` (le richieste sono firmate HMAC come da documentazione Smoobu). Smoobu accetta un solo prezzo per appartamento: ALMA manda quello del *portale di riferimento*; le differenze tra portali vanno impostate dentro Smoobu. In ALMA scrivi per ogni appartamento l'ID Smoobu (il pulsante *Verifica collegamento* mostra l'elenco).
- **Webhook**: aggiungi `PREZZI_WEBHOOK` (https://…) ed eventualmente `PREZZI_WEBHOOK_TOKEN`; ALMA invia un JSON con i prezzi di ogni portale spuntato (utile per Make/Zapier e per prezzi diversi per portale).
- Il collegamento Smoobu non è stato provato con un account reale: usa Prova e controlla il primo invio su un solo appartamento.

**Attivazione**: nello script Google esegui una volta `attivaPrezzi` (controllo ogni 6 ore, invia solo i prezzi cambiati). Il pulsante *Controlla ora* della scheda calcola subito senza inviare.

**Lista da inserire**: nella scheda, per ogni portale e appartamento, i prezzi dei prossimi mesi raggruppati in intervalli di date consecutive con lo stesso prezzo (si copia o si scarica in CSV per Excel). Serve se imposti i prezzi a mano su Booking e Airbnb.

**Competitor**: i prezzi si inseriscono nella scheda con la *Rilevazione rapida* (date + una struttura per riga: `nome; prezzo`) oppure incollando righe `struttura; dal; al; prezzo`. Non si leggono in automatico dai portali.

Documenti Firestore usati: `prezzi-auto`, `prezzi-comp` (scritti da ALMA), `prezzi-inviati`, `prezzi-stato`, `prezzi-log` (scritti dallo script). Il blocco `PREZZI-MOTORE` è identico in `index.html` e nello script server: se lo cambi, cambialo in entrambi.

## Prezzi stagionali (foglio Excel) e promemoria di fine mese

Procedura a costo zero, senza channel manager né rilevazione dei competitor: il file `ALMA-Prezzi-Stagionali.xlsx` calcola l'elenco dei prezzi da impostare a mano su ALMA, Booking e Airbnb.

1. Foglio *Impostazioni*: data di inizio (primo giorno del mese prossimo), prezzo medio di ogni appartamento, variazione di ogni stagione e mese, variazione per venerdì, sabato, domenica, vigilia di festività e festività, periodi speciali, e per ogni appartamento e portale adeguamento %, minimo e massimo.
2. Foglio *Elenco prezzi*: data per data, il prezzo di ogni appartamento su Sito (ALMA), Booking.com e Airbnb per i mesi scelti (di solito 4).
3. Le festività nazionali 2027-2030 sono nel foglio *Festività*; aggiungi lì eventi locali e ponti.

Il promemoria: l'ultimo giorno di ogni mese ALMA mostra un avviso nella scheda Mail e manda una mail. Per attivarlo esegui una volta `attivaPromemoriaPrezzi` nello script Google (controllo ogni giorno alle 8).

## Rinominare gli appartamenti

In **Gestore > Appartamenti > Nomi degli appartamenti** puoi cambiare il nome degli appartamenti (per esempio «Appartamento 1»). ALMA scarica prima una copia di sicurezza di tutti i dati, poi aggiorna prenotazioni (anche quelle già lette dai portali), prezzi, calendari, coupon e impostazioni, aspetta il salvataggio online, rilegge i calendari dei portali e ricarica la pagina. Se qualcosa manca, nella stessa sezione c'è «Cerca dati con i vecchi nomi»; in alternativa Backup > Importa file con la copia scaricata. Sugli altri dispositivi ricarica ALMA dopo la modifica.

I vecchi nomi restano validi come alias (`alias` nel documento `ical`): i link dei calendari già inseriti su Airbnb e Booking e quelli del modulo di richiesta continuano a funzionare. Il testo libero (note, nomi di gruppi) non viene toccato. Se vuoi rinominare anche un gruppo di appartamenti, il suo link cambia e va aggiornato sui portali.
