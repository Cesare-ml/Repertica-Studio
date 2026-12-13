# Studio Desktop · Sito indipendente / Independent site

[Prova Windows con le due opere fittizie / Isolated Windows sample app](../site-lab/README.md)

## Italiano

**Solo sviluppo, con opere fittizie.** Questo ramo non va inserito in una release. Il catalogo storico in sola lettura, le pubblicazioni dei certificati e la modalità offline di Studio restano separati. Il pilota prevede un archivio attivo su un solo computer per sito.

### Chi lo vede

| Contesto | Risultato |
| --- | --- |
| Build ordinaria senza debug | Il comando nativo e la coda sono esclusi dalla compilazione. |
| Browser, utente disconnesso, permesso assente o negato | La sezione e la colonna sono nascoste. |
| Tauri in sviluppo, account autorizzato dal server | Compare **Impostazioni → Profilo → Il mio sito web**. |
| Sito verificato e collegato | Compare anche **Archivio → Sito indipendente**. |

Il pilota riusa il permesso di collaudo delle aste. Il server verifica l’identità e restituisce `canTestAuctions` da `GET /api/artist/test-capability`. Serve il valore booleano vero. La configurazione attuale di questo controllo supporta un solo soggetto. Nessun indirizzo email o elenco di account viene inserito nel client. L’accesso standard a Studio non cambia. Prima di ampliare il gruppo, introdurre un permesso indipendente per la pubblicazione.

### Permessi MCP e chiave del sito

Si può usare Codex con il connettore MCP integrato per progettare la grafica del portfolio a partire dai dati espressamente autorizzati. Verificare le categorie e i campi accessibili prima di condividere dati con un assistente. Se si approvano modifiche MCP a campi già pubblicati, la sincronizzazione successiva può riportarle sul sito. Il pilota non espone al connettore i comandi di pubblicazione né le chiavi. Non incollare il segreto in chat o nel codice del sito. Se si usa il pannello privato di prova, copiare la chiave una sola volta in Studio. Alla scadenza o dopo la sostituzione scollegare e ricollegare la stessa origine con la nuova chiave, senza cambiare archivio o account.

### Percorso di prova con Studio completo

1. Predisporre un ambiente HTTPS separato con il protocollo v1 descritto sotto, una chiave dedicata e dati fittizi. Tenere il bucket delle foto privato. Il catalogo del sito è pubblico per chi può raggiungere il dominio. Il permesso tester protegge i comandi di Studio. Per un sito riservato occorre limitare anche l’accesso all’origine.
2. Avviare `npm run tauri:dev` su una macchina di prova con le dipendenze di Studio. La configurazione di sviluppo usa il normale percorso dei dati di Studio. Usare un profilo del sistema operativo isolato. Non usare l’archivio personale per le prove. Accedere con il tester abilitato.
3. Inserire l’origine esatta, ad esempio `https://portfolio.example`, e la chiave dedicata. Verificare il dominio prima di confermare. La chiave passa dal campo temporaneo al processo nativo e viene conservata nel portachiavi di sistema. Il sito riceve solo la propria chiave. Il token di Repertica viene usato esclusivamente dal client Repertica.
4. Attivare una sola opera. Controllare titolo, anno, tecnica, supporto, misure e copertina. Descrizione, prezzo fisso in euro, disponibilità, prime cinque immagini della galleria con didascalie e traduzioni sono facoltativi e iniziano disattivati. Esaminare i testi liberi. Studio ricodifica le foto in JPEG senza metadati. Nessun dato su collezionisti, ricevute, note interne o file RAW fa parte del contratto.
5. Aprire il catalogo e la scheda stabile `/opere/{id}`. Modificare un campo approvato e uno privato. Controllare che il sito riceva solo il primo. Dopo la conferma iniziale anche le modifiche future ai campi selezionati vengono inviate. I testi oltre il limite devono essere corretti dall’artista.
6. Interrompere la connessione e disattivare l’opera. Finché il sito non conferma, la scheda può essere visibile. Riavviare Studio, riconnettersi e verificare che pagina, API e precedenti URL delle foto restituiscano 404. Le copie già scaricate dai visitatori restano disponibili sui loro dispositivi.
7. Verificare il comportamento con una chiave revocata, una seconda sessione, un account ordinario, una conferma tardiva, una revisione più recente sul sito e un ripristino da backup. Una risposta incerta lascia la richiesta in attesa. Un conflitto richiede una scelta esplicita.
8. Per concludere, ritirare le opere e attendere la conferma prima di scollegare il sito. Scollegare interrompe gli aggiornamenti e rimuove la chiave locale. Le opere online restano visibili. Per invalidare la chiave presso il sito occorre sostituire o rimuovere il segreto del servizio.

### Collezioni pubbliche

Nella conferma di pubblicazione, scegliere **Collezioni sul sito → Aggiungi collezione**. Si possono assegnare fino a otto nomi distinti da 1 a 80 caratteri, su una sola riga. Maiuscole e minuscole contano. I suggerimenti derivano dalle opere già pubblicate sul sito collegato. La selezione è facoltativa e il nome diventa pubblico. L’archivio privato non viene importato. Rimuovere tutte le collezioni mantiene l’opera nel catalogo. Ritirando l’opera si cancellano anche le associazioni locali.

Usare la versione del sito che supporta il campo facoltativo `collections` prima di assegnare il primo nome. Una versione meno recente rifiuta i campi sconosciuti. Le opere senza collezioni usano il formato precedente.

### Ripresa e recupero

La coda locale `site-pilot.sqlite` è separata dall’archivio. La connessione è associata all’account e all’archivio. La coda è distinta anche per origine e identificativo del sito. Dopo un ripristino occorre ricollegare il sito. Ad ogni collegamento manuale Studio controlla gli ID online, 25 per pagina, fino a 10.000 opere. Se trova opere sconosciute interrompe il collegamento. Non cerca corrispondenze per titolo. Per il recupero usare il dispositivo originale oppure lo strumento di inventario e ritiro condizionato del servizio. Questo strumento non ricostruisce i collegamenti persi.

### Ordini di prova

Nella versione di sviluppo completa collega un sito HTTPS di prova che supporti anche la lettura degli ordini. In **Il mio sito web → Ordini di prova** inserisci la chiave di sola lettura, distinta dalla chiave di pubblicazione. Conferma il dominio. Solo il client nativo salva la chiave nel portachiavi di sistema. La prova isolata Windows e la versione ordinaria non includono questa funzione.

Crea un pagamento simulato. Verifica importi, spedizione, quantità e numeri della tiratura. Studio cerca l’opera per identificativo pubblico e revisione nel sito e nell’archivio associati. Una stampa può riferirsi a un originale già venduto. Un quadro già ceduto o con prezzo cambiato richiede una verifica. Il pannello non scrive vendite, incassi, certificati o collezionisti.

Studio verifica gli ordini dopo le pubblicazioni, normalmente ogni minuto mentre è online. Puoi aggiornare subito o consultare le pagine precedenti. Torna agli ultimi ordini per riprendere il controllo automatico. Se il sito è stato ripristinato e il registro non corrisponde più, verifica l’origine e la copia del registro prima di proseguire. Scollegando gli ordini rimuovi la loro chiave e mantieni attive le pubblicazioni. Le copie locali restano in `site-pilot.sqlite`, separato dal backup dell’archivio. Revoca sul sito le chiavi da dismettere.

### Registrazione assistita di prova

1. Apri un ordine pagato e scegli **Prepara la registrazione**. Se la revisione pubblicata è cambiata o il quadro risulta ceduto, verifica l’ordine e la scheda. Il controllo riguarda l’intero ordine misto. La sola vendita del quadro non invalida una stampa con la stessa pubblicazione confermata.
2. Seleziona un collezionista già in archivio oppure crea un profilo numerato di prova. Per un acquisto successivo puoi riutilizzarne il numero. Per una persona già in archivio si salva solo l’ID locale. Il sito non riceve dati del collezionista. Nessun nome viene ricavato dalla spedizione.
3. Inserisci il costo del corriere e le commissioni in euro, anche se pari a zero. Controlla eventuali aste o accordi privati, spunta la verifica e conferma l’ordine nel dialogo di Studio. Il permesso tester viene controllato nuovamente online.
4. Apri **Registro di prova** per il riepilogo di tutte le pagine. Nell’esempio misto il cliente versa 341 € per gli articoli e 25 € per la spedizione. Sottraendo 15 € di corriere e 9,90 € di commissioni restano 341,10 €. Materiali, altri costi e imposte sono esclusi dal calcolo.
5. Apri **Certificati di prova** e sfoglia i tre facsimili del campione, uno per l’originale e due per gli esemplari numerati. Gli oggetti sono esclusi. Il codice di prova è riproducibile e separato dai certificati ufficiali.

L’ordine pagato, le righe e i numeri provengono dal registro locale verificato. Il modulo può assegnare un collezionista e costi, senza modificare il pagamento. Ripetere la stessa conferma conserva la registrazione esistente. Una conferma diversa per lo stesso ordine viene respinta. I dati di prova sopravvivono al riavvio nella coda separata. Sono esclusi dal backup dell’archivio, dai totali reali e dai flussi di pubblicazione. Il controllo delle aste resta manuale.

### Preparazione e spedizioni di prova

Il sito di prova gestisce i colli. Le chiavi di pubblicazione e lettura degli ordini non possono modificare le spedizioni. L’amministratore deve abilitare il servizio di spedizione sullo stesso sito e fornire una chiave dedicata. Usa solo ordini, corrieri e tracking fittizi.

1. In **Il mio sito web → Ordini di prova** espandi un ordine già registrato. Inserisci la chiave spedizioni, conferma l’origine e apri la spedizione. Studio conserva la chiave nel portachiavi del sistema. Puoi scollegare le spedizioni mantenendo attiva la lettura degli ordini.
2. Scegli **Inizia preparazione**. Per un ordine misto prova due colli. Nel primo metti l’originale e una stampa. Il secondo riceve le altre copie e gli oggetti. Controlla i numeri effettivi assegnati al pagamento. Ogni esemplare deve figurare una sola volta.
3. Verifica firme, numeri, certificati e imballaggio quando pertinenti. Conferma il piano. Puoi ridistribuire i pezzi fino alla partenza del primo collo. Il limite è 20 colli per ordine.
4. Inserisci corriere e tracking per ciascun collo e conferma la partenza. Il negozio predispone una bozza se il pagamento include un destinatario. Non parte alcuna email e non viene contattato il corriere. Alla ricezione di ciascun collo scegli **Segna come consegnato**. L’ordine è completo solo dopo l’ultima consegna.
5. La lettura delle spedizioni è esplicita. Se cambia la revisione o manca la risposta, riapri la spedizione e verifica lo stato prima di riprovare. Il sito mantiene lo stato anche a Studio chiuso. Scollegare gli ordini rimuove le chiavi locali per ordini, spedizioni e resi. Revoca sul sito le chiavi da dismettere.

### Resi e rimborsi di prova

Apri un ordine già registrato in **Il mio sito web → Ordini di prova**. Nella sezione **Resi e rimborsi di prova** collega la chiave post-vendita del sito HTTPS di prova e conferma il dominio. Le chiavi di lettura, pubblicazione e spedizione sono indipendenti. Le operazioni sono simulate e lasciano invariati il pagamento d’origine, il registro contabile e l’archivio delle opere.

1. Scegli il prodotto e il numero pagato, per esempio la stampa 2/3. Dopo la consegna scegli **Apri reso**. Una segnalazione di smarrimento durante il trasporto rimane nello storico anche se il pacco viene consegnato più tardi.
2. Registra il controllo fisico. Se il pezzo è danneggiato puoi ritirarlo definitivamente dalla vendita. Per una copia integra rimborsa il prezzo della singola copia, anche in più passaggi. La quota di spedizione ha un limite separato.
3. Scegli **Conferma rientro in magazzino** solo dopo il controllo. La tiratura mantiene il numero originario. Un quadro torna disponibile su richiesta. Per riattivare il carrello sull’originale serve una nuova conferma.
4. Se nessun collo è partito puoi annullare tutto l’ordine. Il sito simula il rimborso del solo importo residuo e blocca la spedizione. Verifica e conferma separatamente la destinazione di ciascun pezzo ancora in studio.

Il riepilogo del singolo ordine sottrae dal totale pagato i rimborsi simulati, le spese di spedizione e le commissioni già inserite in Studio. Il totale del registro di prova conserva gli importi iniziali. Se manca una risposta, riapri lo storico prima di riprovare. Il sito mantiene le rettifiche anche dopo la rimozione della chiave dal PC.

## English

**Development only, with sample works.** Keep this branch out of releases. Use one active desktop archive per site. The historical read-only catalog, certificate publication and local archive remain separate.

Run `npm run tauri:dev` in an isolated OS profile with the usual Studio dependencies. Development uses the normal app data location. Use a separate HTTPS test site and a dedicated publishing key. Only a development Tauri client with a server-verified tester account can open **Settings → Profile → My website**. The pilot reuses the existing Auctions test permission, currently assigned to a single subject. Ordinary accounts, signed-out sessions and the browser cannot enter the pilot.

Confirm the exact origin before sharing the site key. In the archive, review one work and select any optional fields intentionally. The default includes the cover, title and available year, technique, support and dimensions. Description, fixed EUR price, availability, five extra photos with captions and translations remain off until selected. Review free text for personal data. The app automatically syncs future changes to selected fields. Test an edit, interruption, restart, late reply and withdrawal with sample data. Check for 404 responses on the page, API and old media links after confirmation.

Disconnecting stops sync and removes the local key. It leaves existing publications online. Withdraw works first. Revoking tester permission does not revoke the separate website key. Rotate the site secret if necessary. Keep the media bucket private. Anyone with access to the origin can browse the sample portfolio. Restrict the origin separately for private testing.

### MCP permissions and website keys

Use the built-in MCP connector with Codex to design a portfolio from explicitly authorized data. Review the allowed categories and fields before sharing information with an assistant. Approved MCP changes to already published fields can sync on the next update. The pilot keeps publishing commands and credentials outside MCP. Never paste a key into chat or website code. When using the private pilot panel, copy the one-time secret into Studio. After expiration or rotation, disconnect and reconnect the same origin with the new key, keeping the same account and archive.

### Public collections

In the publication review, open **Website collections → Add collection**. Choose up to eight distinct, case-sensitive, single-line names of 1–80 characters. Suggestions come from works already published on the connected site. Membership is optional and names become public. No private archive categories are imported. Clearing the list leaves the work published. Withdrawing clears its local assignments.

Use a site version that supports the optional `collections` array before adding the first name. Older sites reject unknown fields. Works without collections retain the previous payload format.

### Test orders

With the full development client and a compatible HTTPS test site, open **My website → Test orders** after pairing. Enter a dedicated read-only order key and confirm the origin. The native client keeps it in the system vault. This feature is excluded from the isolated Windows sample app and ordinary releases.

Simulate a paid order and check shipping, totals, quantities and numbered copies. Studio links only confirmed publications with the same site, public ID and revision. A print may refer to an already sold original. Check the warnings for a changed price or a duplicate sale. The panel never records a sale, income, certificate or collector.

While online Studio checks orders after publishing, normally once per minute. Refresh manually to load the next batch. Browsing older pages pauses automatic reads until you return to the latest orders. If the shop was restored and the checkpoint conflicts, verify the origin and ledger before resuming. Disconnecting orders removes the read key while preserving publication. Local records remain in `site-pilot.sqlite`, outside archive backups. Revoke retired keys on the server.

The native client reads `GET /v1/studio/orders?cursor=0` with a dedicated Bearer key and `X-Catalog-Site`. Subsequent requests use the last committed sequence and its UUID in `X-Last-Order`. The [sample feed](../tests/fixtures/shop-paid.json) is shared by native and UI tests. Only test EUR orders with the specified fields are accepted. Each transaction validates up to 20 orders and 256 KiB. A reused order ID or an original or print number without a verified resale link aborts the whole batch. Addresses, contact details and payment credentials have no place in the feed.

### Assisted test journal

Open a paid sample order, review the publication matches and choose a local collector or a new numbered sample. Reuse a sample number to group orders without creating real contacts. Enter actual postage and processing fees in EUR, including zero if appropriate. Check for active auctions and private agreements manually, then confirm the specific order. Recording rechecks tester access online. An outdated publication or unavailable original blocks the entire mixed order. A sold source can still match a print at the confirmed revision.

The native transaction rereads the paid order, verifies local artwork identity, price, status and any current sale, and saves the lines, costs and collector reference in the separate site queue. It never accepts payment amounts or artwork choices from the form. Repeating an identical request is safe. Conflicting records are rejected. The journal summarizes all pages. For the mixed fixture, EUR 341 in items plus EUR 25 charged for delivery minus EUR 15 postage and EUR 9.90 in fees leaves EUR 341.10 before other costs and tax.

Browse the sample certificate previews for the original and each numbered copy. Objects have no certificates. The previews have separate test codes with no authentication value. No real sale, receipt, artwork status, contact, certificate or financial report is changed. No collector ID, journal entry or cost is sent to a remote service.

### Test parcels

Use a compatible test shop on the paired HTTPS origin. After recording a test order, open its details, enter the dedicated shipping key and verify the origin. The native client stores it in the OS vault. Publishing and order read keys cannot update parcels. Only use fictional carrier and tracking details.

Start preparing, select up to 20 parcels and set quantities. The final parcel takes the remainder. Check signatures, certificate preparation, numbered copies and packing where applicable. Every paid item must occur exactly once. The plan can be changed until the first dispatch. Confirm each tracking code and delivery independently. Only the final delivery completes the order. The shop may prepare an unsent draft per dispatched parcel with an available recipient. No email, shipping label, carrier notification or payment is triggered.

The site owns shipment history. Reads and writes use the current tester grant, reviewed order, verified site and a separate key. Use `GET /v1/studio/shipping/{orderId}` to reload a shipment, and POST to the same address with the paid sequence, current revision and a specific prepare, pack, ship or deliver command. Check the site after an ambiguous reply or stale revision. Desktop does not blindly replay writes. Shipping access can be disconnected independently. Disconnecting orders removes order, shipping and after-sales credentials. Revoke retired keys on the server.

### Test returns and refunds

Open a recorded test order and connect a dedicated after-sales key for its paired site. Select the actual print number or the position of an object in the order. Start a return on delivery or flag an item lost in transit. Record the inspection on receipt. Refund the selected unit in one or more steps. Postage has a separate cap. Only an intact, fully credited unit can be explicitly restocked. Restored originals require a fresh checkout opt-in. Retired units remain blocked.

Before the first dispatch, cancellation credits the outstanding balance and stops shipping. Each piece still requires a separate stock decision. The order view deducts simulated refunds, local carrier costs and fees from the original total. The original journal totals are unchanged. This simulator never calls a payment provider or writes a sale to the archive.

The native client reads and updates `/v1/studio/returns/{orderId}` with a separate key and the paired site ID. Mutations bind the payment sequence and both the return and shipping revisions. Reload after an uncertain outcome. The pilot supports 512 adjustments per order. On resale of an original or print, the paid event includes `reuses` entries with `sku`, `unit` and `previousSeq` linking each copy to its last sale. Both the server and client must support this extension before enabling stock releases.

### Protocol and failure handling

- The native command accepts status, connect, disconnect, set, sync and, in the full development client, orders. It verifies tester status on the fixed production service for status, connection, each send batch and remote order reads. Arbitrary development identity services cannot grant access. A local intent or disconnect is accepted for up to five minutes after verification while the native account and token are still valid. A new session must start online.
- The system vault holds the site key. Only the site receives this key. The app rejects origin credentials, paths, IP literals, reserved destinations and redirects, pins the checked DNS answers for the batch and does not use a proxy. Use the site's own HTTPS domain. A local loopback Worker cannot pair with the real client.
- A manual connection checks `GET /v1/publisher/info` and the paged authenticated inventory at `/v1/publisher/inventory`. An unknown live ID blocks connection. Restoring a backup requires a fresh link. Recovery can list live works and conditionally withdraw a reviewed revision. It cannot infer lost local mappings.
- Studio reconciles selected works on archive refresh and while running online, including after a restart. Withdrawals take priority. Each sync processes at most five changes, with at most ten successive batches per tick. Published state requires a matching site ID, public work ID, revision and visibility. A lost reply can be retried. A later revision wins. A conflict requires an explicit artist decision.
- The site accepts authenticated PUT and DELETE on `/v1/publisher/artworks/{id}` with `X-Catalog-Site` and `X-Catalog-Revision`. A deletion retains a revision marker. The public list and individual records are served from `/_repertica/artworks` and `/_repertica/artworks/{id}`. No publishing key belongs in a public script.
- The artist site operates independently of a Repertica account. The account check controls this Desktop pilot. This protocol does not grant auction or bid access.

### Verifiche locali / Local checks

```sh
npm run build
npm run test:unit
npm run prepare:icons
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

The native tests use sample data. They do not establish that the production account has tester permission, that an OS vault is available on every device, or that a site is deployed.
