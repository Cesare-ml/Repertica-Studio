# Server MCP locale

Repertica Studio include un server [Model Context Protocol](https://modelcontextprotocol.io) per permettere a un assistente IA **installato sul tuo computer** di consultare l'archivio. Può inoltre proporre o richiedere modifiche, se il proprietario le abilita nelle impostazioni.

## Garanzie

- **Collegamento locale STDIO.** L'assistente avvia il processo e comunica tramite standard input/output; il server MCP non apre una porta in ascolto. Se abiliti la posta, la lettura usa una connessione IMAP al provider configurato e gli invii confermati usano SMTP dall'app.
- **Archivio in sola lettura per il server.** SQLite è aperto con `SQLITE_OPEN_READ_ONLY` e `PRAGMA query_only`. Le richieste abilitate vengono accodate in un file locale separato; solo l'app desktop aperta può applicarle con le normali regole dell'archivio.
- **Contatti dei collezionisti protetti.** Email, telefoni, indirizzi e note private dei collezionisti non vengono esposti. Sono visibili nomi, importi, certificati e descrizioni delle opere. La modifica dei contatti è un permesso separato: consente di inviare nuovi valori, senza leggere quelli già presenti.
- **Fotografie facoltative.** La foto di copertina è disponibile solo se la condivisione è abilitata e viene richiesta esplicitamente; non sono esposti i percorsi. Sono supportati JPEG, PNG e WebP fino a 20 MB.
- **Cronologia locale.** Le modifiche applicate sono registrate nell'archivio con i campi precedenti e nuovi, nella stessa transazione. La coda e i permessi sono conservati nel file locale `mcp-control.sqlite`; i messaggi diagnostici vanno su standard error.
- Funziona mentre l'app è aperta (il database usa WAL), senza bloccarla.

> **Attenzione alla privacy.** Se la posta è abilitata, Studio contatta il provider della casella. Il client collegato può inoltre inviare ciò che riceve, comprese fotografie e messaggi abilitati, al fornitore del modello. Usa soltanto assistenti di cui ti fidi: nomi, importi, descrizioni, immagini e messaggi possono essere dati personali o commerciali.

## Permessi e richieste

In **Impostazioni → Assistenti IA locali (MCP)** scegli una modalità:

Come per le altre funzioni IA di Studio, la gestione dei permessi e delle richieste richiede una sessione abilitata. Prima di ogni modifica diretta l'app verifica nuovamente l'accesso; se la verifica non riesce, la richiesta resta in attesa fino alla scadenza.

- **Sola lettura**, predefinita: nessuna richiesta di scrittura è accettata.
- **Proponi modifiche e attendi conferma**: le richieste sono mostrate nell'app con un'anteprima e si possono approvare o rifiutare. Le nuove analisi, se abilitate, sono applicate automaticamente dopo i controlli.
- **Scrittura diretta**: le richieste abilitate per opere e collezionisti sono elaborate automaticamente dall'app aperta. Vendite, incassi, certificati e invii email richiedono comunque una conferma nell'app.

**Consenti tutto** seleziona tutte le categorie, fotografie e posta incluse, e imposta la modalità con conferma per modifiche e invii; le analisi abilitate sono automatiche. Le scelte diventano effettive soltanto premendo **Salva permessi**. **Disattiva funzioni extra** torna alla sola lettura dell'archivio. Puoi sempre scegliere le singole funzioni.

Le categorie opere, analisi, collezionisti, contatti, vendite/incassi e certificati si abilitano separatamente; il salvataggio delle analisi richiede anche il permesso foto. I permessi si applicano a **tutti** gli assistenti collegati. Il server curatoriale aggiornato usa gli stessi permessi e la stessa coda di Studio; altri server indipendenti possono avere impostazioni proprie.

Le nuove analisi passano un controllo della struttura JSON, dei tipi e delle fonti, e vengono applicate automaticamente mentre Studio è aperto se i permessi e l'accesso sono ancora validi. Un JSON conforme non garantisce che l'interpretazione sia vera; le incertezze restano indicate. L'artista può leggere i risultati nell'assistente IA dell'opera e avviare un'altra analisi scegliendo un modello diverso: anche questa viene salvata automaticamente se supera la verifica locale del JSON. Le precedenti proposte in attesa mantengono la modalità con cui erano state presentate. Il server curatoriale permette di elencare le foto e scegliere fino a cinque dettagli oltre alla copertina.

Quando l'accesso alle fotografie è abilitato, Studio ricodifica localmente la copertina in JPEG, rimuove i metadati incorporati (inclusi eventuali dati EXIF di posizione) e limita l'immagine a 2048 pixel per lato prima di inviarla all'assistente.

## Posta elettronica

**Leggere la posta** consente all'assistente di vedere la casella configurata, le cartelle, le intestazioni e il testo dei messaggi. La lettura usa IMAP in sola lettura, non segna i messaggi come letti e non conserva localmente i corpi ricevuti. L'assistente e il suo fornitore possono ricevere il contenuto letto: i messaggi vanno considerati dati non attendibili. L'elenco è paginato: usa `next_offset` e `uid_validity` per consultare i messaggi meno recenti. Nuovi arrivi o cancellazioni possono spostare le pagine. Per i messaggi oltre 1 MiB, Studio legge la struttura e scarica solo la parte testuale, fino a 1 MiB; gli allegati non vengono scaricati.

`search_mail_messages` cerca per mittente, destinatario, oggetto, testo, data e messaggi non letti. Usa `next_before_uid` e `uid_validity` per continuare la ricerca senza ripartire dai nuovi arrivi. I caratteri non ASCII richiedono che il provider IMAP supporti `UTF8=ACCEPT`.

**Inviare email** abilita proposte di messaggi di testo senza allegati. Ogni invio, anche in modalità diretta, richiede una conferma nell'app che mostra mittente, destinatari, oggetto e testo. L'app controlla che la casella non sia cambiata dopo la proposta. Un'email già in invio non può essere annullata. La richiesta è registrata come avviata prima della trasmissione e non viene mai reinviata automaticamente: se Studio si interrompe o l'esito SMTP è incerto, controlla la cartella Inviati prima di riprovare. Il testo in attesa di approvazione è conservato nella coda locale e viene rimosso dalla coda quando la richiesta è rifiutata, revocata o avviata. Le password rimangono nel portachiavi del sistema.

Con lettura e invio entrambi abilitati, `reply_mail_request` prepara una risposta ricavando i destinatari da Reply-To o From e, se presente, il riferimento alla conversazione dal messaggio originale. Anche questa richiesta attende sempre la conferma in Studio.

Una risposta `pending` significa soltanto che la richiesta è stata accodata, non che l'operazione sia stata eseguita. Consulta `get_write_request`: solo `applied` indica successo. L'app deve essere aperta per elaborare le richieste; le proposte scadono dopo sette giorni, le analisi automatiche e le richieste dirette dopo 30 minuti. Usa la stessa `request_key` per ripetere una richiesta senza crearne una seconda.

Gli aggiornamenti richiedono la revisione `updated_at` della scheda e falliscono se la scheda è cambiata. Per una vendita occorrono le revisioni sia dell'opera sia del collezionista. La conferma è legata alla richiesta mostrata: se cambia il contenuto, il saldo dell'incasso o il nome dell'artista mostrato per un certificato, occorre rivederla. Vendite, incassi e certificati riutilizzano i controlli dell'app: per esempio, non si può registrare un incasso superiore al residuo. I certificati emessi restano immutabili. Non sono disponibili cancellazioni tramite MCP.

I permessi sono verificati a ogni richiesta e prima dell'applicazione; la revoca blocca le nuove operazioni e annulla le richieste dirette ancora in attesa. Studio comunica ai client MCP collegati quando cambia l'elenco degli strumenti; se il client non aggiorna l'elenco automaticamente, riavvialo. Il backup dell'archivio comprende la cronologia delle modifiche, non la coda né i permessi locali: dopo un ripristino questi tornano disattivati.

## Account artisti e PIN

Ogni account ha la propria cartella dati e i propri permessi MCP: la configurazione creata da un account legge solo quell'account. Le configurazioni esistenti continuano a leggere il primo. Se un account ha un PIN, il server MCP rifiuta ogni richiesta su quella cartella.

## Configurazione

**Da Impostazioni, senza terminale.** In **Impostazioni → Assistenti IA locali (MCP)** l'app riconosce gli assistenti installati e mostra per ciascuno lo stato del collegamento (non trovato, non collegato, collegato, da aggiornare). Il pulsante **Collega** mostra il file che verrà modificato, chiede conferma, aggiunge soltanto la voce `repertica-studio` e conserva una copia del file originale (`<file>.repertica-backup`). **Scollega** rimuove solo quella voce. Dopo ogni modifica va riavviato l'assistente.

| Assistente | File modificato | Formato |
|---|---|---|
| Claude Desktop | `%APPDATA%\Claude\claude_desktop_config.json` (anche la versione Microsoft Store) | JSON, sezione `mcpServers` |
| Codex (OpenAI) | `~/.codex/config.toml` (o `$CODEX_HOME`) | TOML, tabella `[mcp_servers.repertica-studio]` |
| Cursor | `~/.cursor/mcp.json` | JSON, `mcpServers` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | JSON, `mcpServers` |
| Gemini CLI | `~/.gemini/settings.json` | JSON, `mcpServers` |
| Visual Studio Code | `%APPDATA%\Code\User\mcp.json` | JSON, sezione `servers` con `"type": "stdio"` |

Il collegamento non tocca mai le altre impostazioni o gli altri server MCP: nei file JSON l'ordine delle chiavi è conservato, in `config.toml` anche commenti, formattazione e le altre tabelle. Un file che non si può leggere (JSON o TOML non valido, sezione di tipo inatteso) viene lasciato intatto e l'errore è mostrato accanto all'assistente. Se l'app viene spostata, lo stato diventa «da aggiornare» e basta un clic su **Aggiorna il collegamento**.

**ChatGPT.** L'app e il sito di ChatGPT si collegano soltanto a server MCP online (HTTP) e non possono usare un server locale su STDIO: per i prodotti OpenAI si usa Codex. Claude Code non è configurato automaticamente (il suo file contiene molte altre impostazioni): si collega con il comando mostrato nella configurazione manuale.

**Altri assistenti.** Nella stessa sezione, **Configurazione manuale per altri assistenti** mostra, con il percorso corretto dell'eseguibile e dell'archivio e un pulsante per copiare, il JSON, la tabella TOML per Codex e i comandi `codex mcp add` / `claude mcp add`. Esempio JSON (Windows):

```json
{
  "mcpServers": {
    "repertica-studio": {
      "command": "C:\\Program Files\\Repertica Studio\\Repertica Studio.exe",
      "args": ["--mcp", "--data-dir", "C:\\Users\\Anna\\AppData\\Local\\it.repertica.studio"]
    }
  }
}
```

Dalla riga di comando (uso avanzato): `"Repertica Studio" --mcp [--data-dir <cartella>]`. Senza `--data-dir` si usa la variabile `REPERTICA_DATA_DIR` e, in mancanza, la cartella standard dell'app (`%LOCALAPPDATA%\it.repertica.studio`, `~/Library/Application Support/it.repertica.studio`, `~/.local/share/it.repertica.studio`).

Se l'archivio non esiste o ha uno schema diverso da quello dell'app (apri prima l'app per aggiornarlo), il processo termina con un messaggio su standard error e codice di uscita 1.

## Strumenti

| Strumento | Descrizione |
|---|---|
| `archive_overview` | Conteggi (opere per stato, collezionisti, vendite, certificati) e totali venduto, incassato e da incassare. |
| `archive_statistics` | Opere per anno e tecnica, vendite per anno di vendita e incassi per anno di incasso. |
| `search_artworks` | Ricerca per parole e filtri per stato, anno, tecnica, supporto, acquirente, dimensioni e prezzo calcolato. `"frasi tra virgolette"` = parole consecutive. Usa `offset` e `next_offset` per scorrere tutte le pagine (`limit` max 50). Se l'archivio cambia durante la lettura, ripeti la ricerca per ottenere una panoramica coerente. |
| `get_artwork` | Scheda completa per `id` o `code`, con vendita, saldo, certificati, numero di fotografie e caratteristiche (`signed`, `final_varnish_applied`, `framed`). |
| `list_collectors` | Nomi con numero e totale degli acquisti; filtro `query`, `limit` (max 200). Nessun contatto. |
| `list_sales` | Vendite dalla più recente con incassato e residuo; filtro `year`, `limit` (max 200). |
| `list_certificates` | Certificati emessi (seriale, data, opera, artista). |

Se abilitati compaiono anche `get_artwork_photo`, `create_artwork_request`, `update_artwork_request`, `create_collector_request`, `update_collector_request`, `record_sale_request`, `record_receipt_request`, `issue_certificate_request` e `get_write_request`. I contatti possono essere inclusi solo quando il permesso dedicato è attivo. Gli strumenti di richiesta dichiarano `readOnlyHint: false`; la richiesta in sé modifica solo la coda.

Gli importi sono in centesimi (`*_cents`, interi esatti) e in testo (`*_eur`, per esempio `1500.50`).

Versioni di protocollo supportate: 2025-06-18, 2025-03-26 e 2024-11-05 (JSON-RPC 2.0, un messaggio per riga; i batch non sono supportati).

## Verifica

`cargo test` esegue test di protocollo, ricerca paginata, privacy, autorizzazioni, revoca, concorrenza, idempotenza e test end-to-end che avviano l'eseguibile vero con `--mcp` e dialogano tramite pipe.

## Limiti

- Lo schema supportato è quello corrente (quello scritto dalla versione corrente dell'app); un archivio più vecchio va prima aperto con l'app.
- Ogni richiesta di lettura interroga lo stato corrente dell'archivio; non ci sono notifiche delle modifiche ai dati.
- Nessuna autenticazione: chi può avviare il programma sul tuo computer, con il tuo utente, può leggere l'archivio, come già con il file SQLite.
