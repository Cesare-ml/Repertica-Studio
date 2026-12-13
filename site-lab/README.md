# Repertica Studio Lab · Windows x64

[Italiano](#prova-del-portfolio) · [English](#portfolio-test) · [Protocollo e archivio / Protocol and archive](../docs/INDEPENDENT_SITE_PILOT.md)

## Prova del portfolio

Questa finestra di sviluppo esegue il collegamento di Studio a un solo portfolio di collaudo. Le due opere digitali **Laguna** e **Colli** sono inventate e vengono generate sul computer. La versione pubblica di Studio resta separata. All’avvio la finestra mostra l’accesso a Repertica. I comandi del sito compaiono solo dopo la conferma del permesso tester.

![Finestra con opere simulate / Sample view](studio-lab.png)

Anteprima locale con collegamento simulato. Usa il dominio mostrato dal tuo pannello personale. / Local preview with a simulated connection. Use the address from your private panel.

### Primo collegamento

1. Apri **Repertica-Studio-Lab.exe** da una cartella estratta, su Windows x64 con WebView2. Controlla che nella barra ci sia **Lab**. Il programma di prova è privo di firma di distribuzione. Verifica l’origine e l’impronta SHA-256 prima dell’avvio. Non disabilitare le protezioni del computer.
2. Scegli **Accedi a Repertica**, completa l’accesso nel browser e torna alla finestra. Accedi anche al pannello privato con l’identità Cloudflare autorizzata. Le due sessioni sono distinte.
3. Nel pannello seleziona **Verifica dominio** e poi **Genera chiave**. Se il record predisposto è scaduto, chiedi una nuova verifica al gestore del sottodominio. Il pannello mostra la chiave per una sola volta. Copia indirizzo del portfolio e chiave in Lab, seleziona **Verifica e collega** e controlla il destinatario.
4. Su **Laguna I**, scegli **Pubblica**, seleziona ad esempio **Acqua** e conferma. Attendi **Pubblicata**. Visita il portfolio riservato e verifica che compaia solo Laguna. Seleziona la collezione **Acqua** e apri la scheda. Annota il suo indirizzo.
5. In Lab usa **Varia titolo** e conferma. Ricarica la scheda allo stesso indirizzo. Verifica il titolo **Laguna II** e la presenza nella collezione. Chiudi e riapri Lab per verificare il portachiavi e il ripristino dello stato.
6. Seleziona **Porta offline**, poi attendi **Privata**. Ricarica la pagina e la scheda nel browser. Controlla che l’opera sia assente. Chiudi il test con **Scollega**, **Revoca accesso** nel pannello e **Esci** in Lab.

### Se qualcosa si interrompe

- **In attesa** indica un’operazione da confermare. Torna online e usa **Sincronizza ora** o **Riprova**. Se l’autorizzazione è scaduta, ripeti il controllo tester.
- Una chiave scaduta o revocata blocca nuove scritture. Genera una nuova chiave nel pannello e ricollega lo stesso portfolio sullo stesso computer. Scollegare o revocare lascia le opere già pubblicate sul sito. Ritirale prima di chiudere il test.
- Mantieni il profilo finché tutte le opere sono tornate private. In presenza di opere sconosciute o di una cartella estranea l’app si ferma. Non copiare l’archivio di Studio in Lab.
- Per segnalare problemi indica passaggio, ora e messaggio. Escludi chiavi, link di autenticazione, schermate del portachiavi e dati del tuo archivio.

![Scheda dopo aver cambiato il titolo / Updated artwork](portfolio.png)

## Portfolio test

Use **Repertica-Studio-Lab.exe** on Windows x64 with WebView2. The development executable is unsigned. Verify its origin and SHA-256 before opening. Keep Windows protections on. Look for **Lab** in the header.

1. Choose **Sign in to Repertica**. Only the designated tester can open the website controls. The app generates **Laguna** and **Colli** locally. The private Cloudflare panel uses its own sign-in.
2. In the assigned panel, choose **Verify domain** and **Generate key**. Ask the domain administrator for a fresh verification if the prepared record has expired. Copy the portfolio address and single-display key into Lab and choose **Verify and connect**. Review the destination.
3. **Publish** Laguna I in **Acqua**. Wait for **Published**, then check the collection and detail page on the private website. Colli should remain private. Choose **Vary title**, confirm, reload the same artwork URL and check for **Laguna II**. Reopen Lab to check the system vault and persisted state.
4. Choose **Take offline**, wait for **Private** and reload both the list and the previous artwork page. Then **Disconnect**, revoke the key in the panel and **Sign out**. Disconnecting or revoking a key leaves published works online.
5. If offline, reconnect and choose **Sync now** or **Retry**. For an expired key, reconnect the same portfolio and profile with a new key. Keep the profile until all works have been withdrawn. Report the step and the error message without credentials or authentication links.

## Sviluppo · Development

Su Windows con Node 22, Rust stabile, strumenti MSVC, Windows SDK e WebView2, estrai il ramo di sviluppo in una cartella dedicata. Avvia `site-lab/Studio-Lab.cmd` dalla copia dei sorgenti. Il primo avvio installa le dipendenze npm se necessarie e compila il progetto. Può richiedere diversi minuti. Il comando non avvia Studio ordinario.

On Windows with Node 22, stable Rust, MSVC build tools, Windows SDK and WebView2, double-click `site-lab/Studio-Lab.cmd` from an isolated source checkout. The first run may take several minutes. For a manual build, run the following from the repository root.

```powershell
npm ci --no-audit --no-fund
npm run site:lab
```

- The launcher sets an isolated Cargo target. A manual build defaults to `src-tauri/target/debug/repertica-studio.exe`. The temporary tester package renames that file to `Repertica-Studio-Lab.exe`.
- The build uses an embedded webview with six native commands. It cannot open an ordinary archive, import arbitrary files, start the MCP server, install updates or place bids. The only Auctions operation is a read of the existing tester capability. Identity requests go to the normal sign-in provider.
- The local profile is `%LOCALAPPDATA%\it.repertica.studio.sitelab\samples-v1`. The queue and archive stay there. Separate credential labels hold the device grant and website key. Keep this directory intact between tests.
- The lab includes a pin for the approved origin and requires the expected site ID. The pin does not authenticate the tester. The existing server gate and website key checks still apply. Release and preview builds with this feature fail at compile time. This branch must stay out of the public release process.
