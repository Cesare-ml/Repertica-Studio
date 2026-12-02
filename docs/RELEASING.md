# Pubblicare una versione e aggiornamenti automatici

Repertica Studio controlla da solo se esiste una versione più recente tra le **release di GitHub** (`Cesare-ml/Repertica-Studio`), mostra un avviso, scarica il pacchetto, ne verifica la firma, lo installa e si riavvia.

## Come funziona per chi usa l'app

- Pochi secondi dopo l'avvio, e poi ogni 6 ore mentre l'app resta aperta, l'app legge `latest.json` dall'ultima release. Il controllo si può disattivare in **Impostazioni → Aggiornamenti**, dove c'è anche **Cerca aggiornamenti**.
- Se c'è una versione nuova compare un avviso in alto con **Scarica e installa**. Non viene installato nulla senza questo clic.
- Se il backup automatico è attivo, prima dell'installazione se ne esegue uno. Se fallisce (per esempio l'unità esterna non è collegata) l'installazione si ferma e si può scegliere **Installa senza backup**.
- Il download mostra l'avanzamento; a fine installazione l'app si riavvia (su Windows lo fa l'installatore).
- L'indirizzo del feed è fissato nel programma, il pacchetto deve essere in HTTPS dalle release di questo repository e deve avere una firma valida: altrimenti viene scartato. Le versioni di prova (`1.0.0-beta.1`) non vengono proposte.
- Dalla 0.1.12 il feed include anche un'attestazione firmata della versione massima dello schema dell'archivio, legata a versione, indirizzi e firme dei pacchetti di tutte le piattaforme. Se manca o non è verificabile per una release nuova, l'app non propone l'installazione; le versioni storiche conosciute usano il limite accertato nei rispettivi sorgenti.
- Una build **senza chiave pubblica** (per esempio `tauri dev` o una build locale) non controlla né installa nulla e lo dichiara in Impostazioni.

I dati dell'archivio non vengono toccati dall'installazione. Se la nuova versione cambia lo schema dell'archivio, la migrazione avviene alla prima apertura ed è solo in avanti: per questo conviene tenere attivo il backup automatico.

## Configurazione una tantum (chi pubblica le release)

1. Genera la coppia di chiavi di firma, **fuori dal repository**:

   ```powershell
   npx tauri signer generate -w $HOME\.tauri\repertica-studio.key
   ```

   Scegli una password. Il comando scrive la chiave privata nel file indicato e stampa la chiave pubblica (file `.key.pub`).
2. Su GitHub, in **Settings → Secrets and variables → Actions**:
   - *Secret* `TAURI_SIGNING_PRIVATE_KEY`: il contenuto del file `.key` (la chiave privata);
   - *Secret* `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: la password scelta;
   - *Variable* `REPERTICA_UPDATER_PUBLIC_KEY`: il contenuto del file `.key.pub` (la chiave pubblica non è segreta).
3. Conserva la chiave privata in un luogo sicuro: **chi la perde non può più pubblicare aggiornamenti** che le installazioni esistenti accettino, e chi la ottiene può firmare aggiornamenti falsi. Non va mai inserita nel repository.

## Pubblicare una versione

1. Aumenta la versione, uguale, in `package.json`, `src-tauri/Cargo.toml` e `src-tauri/tauri.conf.json` (per esempio `0.2.0`).
2. Esegui il commit e crea il tag con la lettera `v`:

   ```powershell
   git tag v0.2.0
   git push origin v0.2.0
   ```

3. Il workflow **Release** controlla che tag e versioni coincidano e che chiavi e variabili esistano, poi compila per Windows e macOS (Apple Silicon e Intel, uno alla volta), firma i pacchetti e prepara una **release in bozza**. Dopo tutte le piattaforme firma l'attestazione dello schema e aggiorna `latest.json`.
4. Verifica gli installatori, le firme, la migrazione su una copia dell'archivio e il feed completo. Pubblica la bozza solo dopo una revisione esplicita: soltanto la release pubblicata può essere proposta agli utenti.
5. Le installazioni già configurate con la stessa chiave pubblica trovano la nuova versione al controllo successivo. Una build locale senza chiave di aggiornamento richiede un primo passaggio manuale a un pacchetto firmato e compatibile: pubblicare il feed non può configurare retroattivamente l'eseguibile già installato.

Note: la release deve essere pubblicata (non bozza né pre-release) perché l'indirizzo `releases/latest/download/latest.json` la veda. Gli installatori non sono firmati con certificati di code signing: Windows SmartScreen può mostrare un avviso al primo avvio («Altre informazioni → Esegui comunque»), e le app macOS sono firmate solo ad-hoc e non notarizzate, quindi Gatekeeper può chiedere di aprirle con clic destro → Apri (o da Impostazioni di sistema → Privacy e sicurezza). I pacchetti di aggiornamento sono invece firmati con la chiave del progetto e verificati dall'app. Per evitare gli avvisi servono un certificato di code signing per Windows e Apple Developer ID con notarizzazione per macOS.

**Completare una release ancora in bozza:** in GitHub, Actions → Release → *Run workflow*, scrivi il tag e, se necessario, spunta *only_macos*. Il workflow rifiuta di modificare una release già pubblicata e riattesta il feed solo dopo aver verificato che contenga tutte le piattaforme.

## Cosa non è stato verificato

La logica dell'aggiornamento e l'attestazione dello schema sono coperte da test. Il ciclo completo scarica → verifica → installa → riavvia va inoltre collaudato con pacchetti firmati e un archivio di prova prima della pubblicazione.
