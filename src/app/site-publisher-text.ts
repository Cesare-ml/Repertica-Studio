import type { AppLanguage } from './i18n';
const labels = {
  copyCodes: ['Copia codici per il sito', 'Copy codes for website', 'Copiar códigos para el sitio', 'Copier les codes pour le site', 'Codes für die Website kopieren'],
  codesCopied: [
    'Copiati solo i codici delle opere selezionate in elenco. In INIZIA-QUI incollali in «Codice dell’opera». Il primo sarà la copertina.',
    'Only the codes of selected works in this list were copied. In START-HERE, paste them into “Artwork code”. The first work will be the cover.',
    'Solo se copiaron los códigos de las obras seleccionadas en la lista. Pégalos en «Artwork code» en START-HERE. La primera obra será la portada.',
    'Seuls les codes des œuvres sélectionnées dans la liste ont été copiés. Collez-les dans «Artwork code» de START-HERE. La première œuvre servira de couverture.',
    'Nur die Codes der ausgewählten Werke in der Liste wurden kopiert. Füge sie in START-HERE unter „Artwork code“ ein. Das erste Werk wird zum Titelbild.'
  ],
  codesCount: [
    'Seleziona da 1 a 24 opere visibili in elenco. Nessun codice copiato.',
    'Select 1 to 24 works visible in this list. No codes copied.',
    'Selecciona de 1 a 24 obras visibles en la lista. No se copió ningún código.',
    'Sélectionnez 1 à 24 œuvres visibles dans la liste. Aucun code copié.',
    'Wähle 1 bis 24 angezeigte Werke aus. Es wurden keine Codes kopiert.'
  ],
  codesInvalid: [
    'Nessun codice copiato. Scegli opere con codici diversi come ART-0003. Per altri formati usa una foto in INIZIA-QUI.',
    'No codes copied. Choose works with distinct codes like ART-0003. For other formats, use a photo in START-HERE.',
    'No se copió ningún código. Elige obras con códigos distintos como ART-0003. Para otros formatos usa una foto en START-HERE.',
    'Aucun code copié. Choisissez des œuvres avec des codes distincts comme ART-0003. Pour les autres formats, utilisez une photo dans START-HERE.',
    'Keine Codes kopiert. Wähle Werke mit unterschiedlichen Codes wie ART-0003. Nutze bei anderen Formaten ein Foto in START-HERE.'
  ],
  codesBlocked: [
    'Studio non è riuscito a copiare i codici. In INIZIA-QUI puoi scriverli in «Codice dell’opera», separati da virgole.',
    'Studio could not copy the codes. In START-HERE, type them into “Artwork code”, separated by commas.',
    'Studio no pudo copiar los códigos. Escríbelos en «Artwork code» de START-HERE separados por comas.',
    'Studio n’a pas pu copier les codes. Saisissez-les dans «Artwork code» de START-HERE, séparés par des virgules.',
    'Studio konnte die Codes nicht kopieren. Gib sie in START-HERE unter „Artwork code“ durch Kommas getrennt ein.'
  ],
  settings: ['Il mio sito web', 'My website', 'Mi sitio web', 'Mon site web', 'Meine Website'],
  pilot: ['In prova', 'Pilot', 'En pruebas', 'En test', 'Testbetrieb'],
  column: ['Sito indipendente', 'Independent site', 'Sitio independiente', 'Site indépendant', 'Eigene Website'],
  notConnected: ['Sito non collegato', 'Website not connected', 'Sitio no conectado', 'Site non connecté', 'Website nicht verbunden'],
  linkSite: ['Collega il sito', 'Connect website', 'Conectar el sitio', 'Connecter le site', 'Website verbinden'],
  preview: [
    'Per l’anteprima del sito con Codex, scegli «Disattiva funzioni extra» e «Salva permessi». In sola lettura, una ricerca può comunque mostrare acquirente e prezzo. Abilita le foto solo se vuoi condividerle.',
    'For a website preview with Codex, choose “Turn off additional features” and “Save permissions”. Even a read-only search may show buyer and price. Only enable photos if you wish to share them.',
    'Para una vista previa del sitio con Codex, desactiva las funciones adicionales y guarda los permisos. Incluso en modo de solo lectura, una búsqueda puede mostrar el comprador y el precio. Activa las fotos solo si quieres compartirlas.',
    'Pour un aperçu du site avec Codex, désactivez les fonctions supplémentaires et enregistrez les autorisations. Même en lecture seule, une recherche peut afficher l’acheteur et le prix. Activez les photos si vous souhaitez les partager.',
    'Für eine Website-Vorschau mit Codex deaktiviere die Zusatzfunktionen und speichere die Berechtigungen. Auch bei reinem Lesezugriff können Käufer und Preis erscheinen. Aktiviere Fotos nur, wenn du sie teilen möchtest.'
  ],
  connected: ['Sito collegato', 'Website connected', 'Sitio conectado', 'Site connecté', 'Website verbunden'],
  archive: ['Vai all’archivio', 'Go to archive', 'Ir al archivo', 'Accéder aux archives', 'Zum Archiv'],
  openSite: ['Apri il sito', 'Open website', 'Abrir sitio', 'Ouvrir le site', 'Website öffnen'],
  viewWork: ['Vedi sul sito', 'View on site', 'Ver en el sitio', 'Voir sur le site', 'Auf der Website ansehen'],
  choose: [
    'Scegli un’opera di prova con una copertina. Nella colonna «Sito indipendente» premi «Pubblica sul sito», controlla cosa si vedrà e conferma.',
    'Choose a sample artwork with a cover. Under “Independent site”, select “Publish on site”, check what will appear and confirm.',
    'Elige una obra de prueba con portada. En «Sitio independiente», pulsa «Publicar en el sitio», revisa lo que se mostrará y confirma.',
    'Choisissez une œuvre de test avec une couverture. Dans «Site indépendant», sélectionnez «Publier sur le site», vérifiez les données visibles et confirmez.',
    'Wähle ein Testwerk mit Titelbild. Klicke unter „Eigene Website“ auf „Auf der Website veröffentlichen“, prüfe die sichtbaren Angaben und bestätige.'
  ],
  check: [
    'Quando leggi «Pubblicata», premi «Vedi sul sito». Per toglierla dal sito, scegli «Ritira dal sito» e attendi «Privata». La scheda resta in archivio.',
    'Once the status is “Published”, choose “View on site”. To take the work down, choose “Remove from site” and wait for “Private”. It stays in your archive.',
    'Cuando veas «Publicada», pulsa «Ver en el sitio». Para quitarla, elige «Retirar del sitio» y espera a que indique «Privada». La obra sigue en el archivo.',
    'Quand l’état indique «Publiée», choisissez «Voir sur le site». Pour la retirer, choisissez «Retirer du site» et attendez «Privée». La fiche reste dans vos archives.',
    'Bei „Veröffentlicht“ wähle „Auf der Website ansehen“. Zum Entfernen wähle „Von der Website entfernen“ und warte auf „Privat“. Das Werk bleibt im Archiv.'
  ],
  setup: [
    'Nel pannello del tuo sito di prova scegli «Genera chiave» e «Copia per Studio». Incolla nella casella «Chiave di pubblicazione». L’indirizzo si compila da solo.',
    'In your test website panel, choose “Generate key” and “Copy for Studio”. Paste into “Publishing key”. The address fills in automatically.',
    'En el panel de prueba, elige «Genera chiave» y «Copia per Studio» en italiano. Pega en «Clave de publicación». La dirección se rellena automáticamente.',
    'Dans le panneau de test en italien, choisissez «Genera chiave» puis «Copia per Studio». Collez dans «Clé de publication». L’adresse se remplit automatiquement.',
    'Wähle im italienischen Testbereich „Genera chiave“ und „Copia per Studio“. Füge die Daten unter „Veröffentlichungsschlüssel“ ein. Die Adresse wird automatisch ergänzt.'
  ],
  origin: ['Indirizzo del sito', 'Website address', 'Dirección del sitio', 'Adresse du site', 'Website-Adresse'],
  key: ['Chiave di pubblicazione', 'Publishing key', 'Clave de publicación', 'Clé de publication', 'Veröffentlichungsschlüssel'],
  keyHint: [
    'Puoi anche incollare prima l’indirizzo e poi la chiave. Conferma solo se riconosci il tuo sito. Tieni la chiave fuori dalle chat.',
    'You can also paste the address first, then the key. Confirm only if you recognize your site. Keep your key out of chats.',
    'También puedes pegar primero la dirección y luego la clave. Confirma solo si reconoces tu sitio. No compartas la clave en chats.',
    'Vous pouvez aussi coller l’adresse puis la clé. Confirmez uniquement si vous reconnaissez votre site. Gardez la clé hors des discussions.',
    'Du kannst auch erst die Adresse und dann den Schlüssel einfügen. Bestätige nur, wenn du deine Website erkennst. Teile den Schlüssel niemals in Chats.'
  ],
  connect: ['Verifica e collega', 'Verify and connect', 'Verificar y conectar', 'Vérifier et connecter', 'Prüfen und verbinden'],
  disconnect: ['Scollega', 'Disconnect', 'Desconectar', 'Déconnecter', 'Trennen'],
  disconnectHint: [
    'Le opere già online resteranno visibili e gli aggiornamenti si fermeranno. Per ritirarle, scegli prima «Ritira dal sito» in archivio e attendi «Privata». Scollegare il sito?',
    'Published works will stay online and updates will stop. To take them down, first choose “Remove from site” in the archive and wait for “Private”. Disconnect this website?',
    'Al desconectar cesan las actualizaciones. Las obras publicadas seguirán visibles. Para retirarlas, elige «Retirar del sitio» y espera a «Privada». ¿Desconectar el sitio?',
    'La déconnexion interrompt les mises à jour. Les œuvres publiées resteront visibles. Pour les retirer, choisissez «Retirer du site» et attendez «Privée». Déconnecter ce site ?',
    'Beim Trennen enden die Aktualisierungen. Veröffentlichte Werke bleiben sichtbar. Wähle zuerst „Von der Website entfernen“ und warte auf „Privat“. Website trennen?'
  ],
  invalidAddress: [
    'Copia l’indirizzo completo dal pannello del sito, poi incolla di nuovo la chiave.',
    'Copy the full address from your website panel, then paste the key again.',
    'Copia la dirección completa del panel y vuelve a pegar la clave.',
    'Copiez l’adresse complète depuis le panneau puis collez à nouveau la clé.',
    'Kopiere die vollständige Adresse aus dem Website-Bereich und füge den Schlüssel erneut ein.'
  ],
  wrongWebsite: [
    'Il sito copiato è diverso da quello indicato. Controlla l’indirizzo prima di riprovare.',
    'The copied website differs from the one shown. Check the address before trying again.',
    'El sitio copiado es distinto del indicado. Comprueba la dirección antes de volver a intentarlo.',
    'Le site copié diffère du site indiqué. Vérifiez l’adresse avant de réessayer.',
    'Die kopierte Website weicht von der angezeigten ab. Prüfe die Adresse vor einem neuen Versuch.'
  ],
  invalidKey: [
    'La chiave manca o è incompleta. Copiala di nuovo dal pannello del sito.',
    'The key is missing or incomplete. Copy it again from your website panel.',
    'Falta la clave o está incompleta. Vuelve a copiarla del panel.',
    'La clé est absente ou incomplète. Copiez-la à nouveau depuis le panneau.',
    'Der Schlüssel fehlt oder ist unvollständig. Kopiere ihn erneut aus dem Website-Bereich.'
  ],
  invalid: [
    'Il sito non risponde come previsto. Verifica l’indirizzo con chi ha preparato il collegamento.',
    'The site did not respond as expected. Check the address with whoever set up the connection.',
    'El sitio no responde como se esperaba. Comprueba la dirección con quien preparó la conexión.',
    'Le site ne répond pas comme prévu. Vérifiez l’adresse avec la personne qui a préparé la connexion.',
    'Die Website antwortet nicht wie erwartet. Prüfe die Adresse mit der Person, die die Verbindung eingerichtet hat.'
  ],
  network: [
    'Studio non riesce a collegarsi. Controlla la connessione a Internet e riprova fra poco.',
    'Studio could not connect. Check your internet connection and try again shortly.',
    'Studio no puede conectarse. Comprueba tu conexión a Internet y vuelve a intentarlo en unos minutos.',
    'Studio ne parvient pas à se connecter. Vérifiez votre connexion Internet et réessayez dans quelques minutes.',
    'Studio kann keine Verbindung herstellen. Prüfe deine Internetverbindung und versuche es gleich noch einmal.'
  ],
  descriptionLong: [
    'Accorcia la descrizione e le traduzioni a 10.000 caratteri ciascuna oppure escludile da «Opzioni».',
    'Shorten the description and translations to 10,000 characters each or turn them off in “Options”.',
    'Acorta la descripción y las traducciones a 10.000 caracteres cada una o desactívalas en «Opciones».',
    'Limitez la description et les traductions à 10 000 caractères chacune ou désactivez-les dans «Options».',
    'Kürze Beschreibung und Übersetzungen auf je 10.000 Zeichen oder deaktiviere sie unter „Optionen“.'
  ],
  imagesLarge: [
    'Le immagini sono troppo grandi. Prova a escludere la galleria da «Opzioni» o scegli una copertina più piccola.',
    'The images are too large. Try turning off the gallery in “Options” or choose a smaller cover.',
    'Las imágenes son demasiado grandes. Desactiva la galería en «Opciones» o elige una portada más pequeña.',
    'Les images sont trop grandes. Désactivez la galerie dans «Options» ou choisissez une couverture plus petite.',
    'Die Bilder sind zu groß. Deaktiviere die Galerie unter „Optionen“ oder wähle ein kleineres Titelbild.'
  ],
  browserFailed: [
    'Studio non riesce ad aprire il browser. Copia l’indirizzo da «Il mio sito web» e aprilo nel browser.',
    'Studio could not open your browser. Copy the address from “My website” and open it in your browser.',
    'Studio no puede abrir el navegador. Copia la dirección de «Mi sitio web» y ábrela en el navegador.',
    'Studio ne parvient pas à ouvrir le navigateur. Copiez l’adresse de «Mon site web» et ouvrez-la dans votre navigateur.',
    'Studio kann den Browser nicht öffnen. Kopiere die Adresse aus „Meine Website“ und öffne sie im Browser.'
  ],
  sync: ['Sincronizza ora', 'Sync now', 'Sincronizar ahora', 'Synchroniser', 'Jetzt synchronisieren'],
  progress: ['Sincronizzazione…', 'Syncing…', 'Sincronizando…', 'Synchronisation…', 'Synchronisierung…'],
  auto: [
    'Tieni Studio aperto e connesso per aggiornare in automatico i dati scelti. Scollegare il sito lascia le opere online.',
    'Keep Studio open and online to update selected details automatically. Disconnecting leaves works online.',
    'Con Studio abierto y conectado se envían los cambios de las obras seleccionadas. Tras una interrupción se reanuda el envío desde la cola local.',
    'Studio envoie les modifications des œuvres sélectionnées quand il est ouvert et connecté. Après une interruption, l’envoi reprend depuis la file locale.',
    'Wenn Studio geöffnet und online ist, sendet es Änderungen der ausgewählten Werke automatisch. Nach einer Unterbrechung fährt es mit der lokalen Warteschlange fort.'
  ],
  waiting: ['In attesa', 'Pending', 'Pendientes', 'En attente', 'Ausstehend'],
  private: ['Privata', 'Private', 'Privada', 'Privée', 'Privat'],
  published: ['Pubblicata', 'Published', 'Publicada', 'Publiée', 'Veröffentlicht'],
  publishPending: ['Pubblicazione in attesa', 'Publication pending', 'Publicación pendiente', 'Publication en attente', 'Veröffentlichung ausstehend'],
  removalPending: [
    'Rimozione in attesa. L’opera potrebbe essere ancora visibile.',
    'Removal pending. The work may still be visible.',
    'Retirada pendiente. La obra podría seguir visible.',
    'Retrait en attente. L’œuvre peut encore être visible.',
    'Entfernung ausstehend. Das Werk ist möglicherweise noch sichtbar.'
  ],
  failure: [
    'Operazione non confermata. Controlla la connessione e la chiave, poi riprova.',
    'Action unconfirmed. Check your connection and key, then try again.',
    'Operación sin confirmar. Revisa la conexión y la clave e inténtalo de nuevo.',
    'Opération non confirmée. Vérifiez la connexion et la clé, puis réessayez.',
    'Aktion nicht bestätigt. Prüfe Verbindung und Schlüssel und versuche es erneut.'
  ],
  unauthorized: [
    'Il sito ha rifiutato la chiave. Ottieni una nuova chiave dal pannello del sito e ricollega lo stesso indirizzo con lo stesso archivio.',
    'The site rejected the key. Get a new key from the website panel and reconnect the same address using the same archive.',
    'El sitio rechazó la clave. Revisa su configuración o vuelve a conectarlo con una clave válida.',
    'Le site a refusé la clé. Vérifiez sa configuration ou reconnectez-le avec une clé valide.',
    'Die Website hat den Schlüssel abgelehnt. Prüfe die Einstellungen oder verbinde sie mit einem gültigen Schlüssel erneut.'
  ],
  publish: ['Pubblica sul sito', 'Publish on site', 'Publicar en el sitio', 'Publier sur le site', 'Auf der Website veröffentlichen'],
  save: ['Aggiorna sul sito', 'Update on site', 'Actualizar en el sitio', 'Mettre à jour sur le site', 'Auf der Website aktualisieren'],
  options: ['Opzioni', 'Options', 'Opciones', 'Options', 'Optionen'],
  cancel: ['Annulla', 'Cancel', 'Cancelar', 'Annuler', 'Abbrechen'],
  review: [
    'Pubblicherai la copertina ottimizzata, il titolo, l’anno, la tecnica, il supporto e le misure disponibili. Le modifiche future a questi dati e ai campi selezionati saranno inviate automaticamente.',
    'You will publish the optimized cover, title, year, technique, support and dimensions where available. Future edits to these and any selected fields will sync automatically.',
    'Se publicarán la portada optimizada, título, año, técnica, soporte y medidas disponibles. Los cambios futuros de estos datos y de los campos elegidos se enviarán automáticamente.',
    'Vous publierez la couverture optimisée, le titre, l’année, la technique, le support et les dimensions disponibles. Les modifications de ces données et des champs choisis seront envoyées automatiquement.',
    'Du veröffentlichst das optimierte Titelbild sowie Titel, Jahr, Technik, Bildträger und Maße, soweit vorhanden. Änderungen an diesen und den ausgewählten Daten werden automatisch übertragen.'
  ],
  includeDescription: ['Descrizione', 'Description', 'Descripción', 'Description', 'Beschreibung'],
  includePrice: ['Prezzo fisso', 'Fixed price', 'Precio fijo', 'Prix fixe', 'Festpreis'],
  includeStatus: ['Disponibilità', 'Availability', 'Disponibilidad', 'Disponibilité', 'Verfügbarkeit'],
  collectionTitle: ['Collezioni sul sito', 'Website collections', 'Colecciones del sitio', 'Collections du site', 'Sammlungen auf der Website'],
  collectionName: ['Nome della collezione', 'Collection name', 'Nombre de la colección', 'Nom de la collection', 'Name der Sammlung'],
  addCollection: ['Aggiungi collezione', 'Add collection', 'Añadir colección', 'Ajouter une collection', 'Sammlung hinzufügen'],
  removeCollection: ['Rimuovi', 'Remove', 'Quitar', 'Retirer', 'Entfernen'],
  collectionHint: [
    'Puoi scegliere o creare fino a 8 collezioni pubbliche per questa opera. Se le rimuovi tutte, l’opera resta nel catalogo.',
    'Choose or create up to 8 public collections for this work. Removing all collections keeps the work in the catalog.',
    'Elige o crea hasta 8 colecciones públicas para esta obra. Si las quitas todas, la obra sigue en el catálogo.',
    'Choisissez ou créez jusqu’à 8 collections publiques pour cette œuvre. Elle reste au catalogue si vous les retirez toutes.',
    'Wähle oder erstelle bis zu 8 öffentliche Sammlungen für dieses Werk. Es bleibt auch ohne Sammlung im Katalog.'
  ],
  invalidCollections: [
    'Usa nomi diversi da 1 a 80 caratteri, su una sola riga e senza spazi all’inizio o alla fine.',
    'Use distinct names of 1 to 80 characters on a single line, without leading or trailing spaces.',
    'Usa nombres distintos de 1 a 80 caracteres en una línea, sin espacios al principio ni al final.',
    'Utilisez des noms distincts de 1 à 80 caractères sur une ligne, sans espaces au début ni à la fin.',
    'Verwende unterschiedliche Namen mit 1 bis 80 Zeichen in einer Zeile, ohne Leerzeichen am Anfang oder Ende.'
  ],
  notForSale: ['Non in vendita', 'Not for sale', 'No está a la venta', 'Hors vente', 'Unverkäuflich'],
  includeGallery: [
    'Prime 5 foto della galleria e didascalie', 'First 5 gallery photos and captions',
    'Primeras 5 fotos de la galería y pies de foto', 'Les 5 premières photos de la galerie et leurs légendes',
    'Erste 5 Galeriefotos und Bildunterschriften'
  ],
  includeTranslations: [
    'Traduzioni dei campi pubblici (fino a 20 lingue)', 'Translations of public fields (up to 20 languages)',
    'Traducciones de los campos públicos (hasta 20 idiomas)', 'Traductions des champs publics (20 langues maximum)',
    'Übersetzungen öffentlicher Felder (bis zu 20 Sprachen)'
  ],
  missing: [
    'Aggiungi una copertina prima di pubblicare.', 'Add a cover before publishing.', 'Añade una portada antes de publicar.',
    'Ajoutez une couverture avant de publier.', 'Füge vor der Veröffentlichung ein Titelbild hinzu.'
  ],
  confirmTarget: [
    'Inviare la chiave di pubblicazione a questo indirizzo?', 'Send the publishing key to this address?',
    '¿Enviar la clave de publicación a esta dirección?', 'Envoyer la clé de publication à cette adresse ?',
    'Veröffentlichungsschlüssel an diese Adresse senden?'
  ],
  replaceConflict: [
    'Sostituire la versione sul sito con questa versione locale?', 'Replace the online version with this local version?',
    '¿Sustituir la versión del sitio por esta versión local?', 'Remplacer la version en ligne par cette version locale ?',
    'Die Online-Version durch diese lokale Version ersetzen?'
  ],
  withdrawConflict: [
    'Ritirare la versione più recente dal sito?', 'Remove the latest version from the site?',
    '¿Retirar la versión más reciente del sitio?', 'Retirer la version la plus récente du site ?',
    'Neueste Version von der Website entfernen?'
  ],
  remove: ['Ritira dal sito', 'Remove from site', 'Retirar del sitio', 'Retirer du site', 'Von der Website entfernen'],
  invalidWork: [
    'Verifica i dati e le fotografie dell’opera.', 'Check the artwork details and photos.',
    'Revisa los datos y las fotografías de la obra.', 'Vérifiez les données et les photos de l’œuvre.',
    'Prüfe Werkdaten und Fotos.'
  ],
  storage: [
    'Verifica l’accesso al portachiavi e all’archivio locale.', 'Check access to the keychain and local archive.',
    'Verifica el acceso al llavero y al archivo local.', 'Vérifiez l’accès au trousseau et aux archives locales.',
    'Prüfe den Zugriff auf den Schlüsselbund und das lokale Archiv.'
  ],
  recovery: [
    'Collegamento sospeso. Il catalogo online non corrisponde a questo archivio. Verifica il sito e recupera le pubblicazioni con il dispositivo originale.',
    'Connection paused. The online catalog does not match this archive. Check the site and recover publications from the original device.',
    'Conexión en pausa. El catálogo en línea no coincide con el archivo. Revisa el sitio y recupera las publicaciones con el dispositivo original.',
    'Connexion suspendue. Le catalogue en ligne ne correspond pas aux archives. Vérifiez le site et récupérez les publications sur l’appareil d’origine.',
    'Verbindung pausiert. Der Onlinekatalog passt nicht zum Archiv. Prüfe die Website und stelle die Einträge auf dem ursprünglichen Gerät wieder her.'
  ],
  privacy: [
    'Controlla che i testi e le immagini selezionati siano adatti alla pubblicazione.',
    'Check that the selected texts and images are suitable for publication.',
    'Comprueba que los textos y las imágenes se puedan publicar.',
    'Vérifiez que les textes et les images sélectionnés peuvent être publiés.',
    'Prüfe, ob die ausgewählten Texte und Bilder veröffentlicht werden dürfen.'
  ],
  conflict: [
    'Versioni in conflitto. Verifica la scheda sul sito prima di sostituirla.',
    'Conflicting versions. Check the work on the site before replacing it.',
    'Versiones en conflicto. Comprueba la obra en el sitio antes de sustituirla.',
    'Versions en conflit. Vérifiez la fiche sur le site avant de la remplacer.',
    'Versionskonflikt. Prüfe vor dem Ersetzen das Werk auf der Website.'
  ]
} as const;
export type SiteLabel = keyof typeof labels;
export function siteText(key: SiteLabel, language: AppLanguage): string {
  return labels[key][({it:0, en:1, es:2, fr:3, de:4} as const)[language] ?? 1];
}
