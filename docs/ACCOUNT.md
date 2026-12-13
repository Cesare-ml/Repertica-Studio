# Account artisti

## Dove stanno i dati

- Primo account: la cartella dati di sempre (`%LOCALAPPDATA%\\it.repertica.studio`). Non viene spostata né modificata.
- Altri account: `%LOCALAPPDATA%\\it.repertica.studio.accounts\\<id>\\archive`, con la stessa struttura.
- Elenco account e impronte dei PIN: `it.repertica.studio.accounts\\accounts.json` (copia precedente in `accounts.json.bak`).

La cartella degli account viene creata solo quando si aggiunge un artista o si imposta un PIN. Rimuovere un account dall'elenco non cancella i suoi file. Disinstallare l'app con «elimina i dati» non tocca gli account aggiuntivi.

## Cambio account

L'app si riavvia: connessione al database, sessione online, contatori della posta e anteprime di un artista non restano in memoria. Il backup pianificato di un account viene eseguito mentre quell'account è aperto; se è saltato, parte quando lo si riapre.

## PIN

Da 4 a 8 cifre, salvato come impronta PBKDF2. Dopo cinque errori l'attesa parte da 30 secondi e raddoppia fino a 15 minuti. Il PIN chiude la finestra e il server MCP, ma **non cifra i file**: chi accede alla stessa utenza del computer può leggerli dalla cartella dati. I backup pianificati continuano anche a account bloccato.

PIN e codice di recupero dimenticati: con l'app chiusa, togliere il blocco `"pin"` dell'account da `accounts.json` ed eliminare `accounts.json.bak`. L'archivio non cambia.

## Accesso online

Il collegamento è facoltativo. Ogni artista conserva il proprio accesso, e un account Repertica appartiene a un solo artista: l'app rifiuta (e revoca) un accesso con un account che un altro artista ha in uso, o da cui il suo archivio riceve le opere. Per spostarlo, prima si disconnette l'artista che lo usa.

Con più artisti l'app aggiunge `prompt=select_account` alla pagina di accesso, che deve quindi far scegliere l'account invece di proseguire con la sessione già aperta nel browser. Serve la versione del servizio identità che riconosce il parametro; con una precedente, se l'app rifiuta l'account, esci da Repertica nel browser e riprova.
