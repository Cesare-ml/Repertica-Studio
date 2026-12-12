import type { AppLanguage } from './i18n';
const labels = {
  settings: ['Il mio sito web', 'My website', 'Mi sitio web', 'Mon site web', 'Meine Website'],
  pilot: ['In prova', 'Pilot', 'En pruebas', 'En test', 'Testbetrieb'],
  column: ['Sito indipendente', 'Independent site', 'Sitio independiente', 'Site indépendant', 'Eigene Website'],
  setup: [
    'Collega un sito predisposto per Studio. Potrai scegliere le opere da pubblicare nell’archivio.',
    'Connect a website set up for Studio. Choose what to publish in your artwork archive.',
    'Conecta un sitio preparado para Studio. Elige en el archivo las obras que quieres publicar.',
    'Connectez un site configuré pour Studio. Sélectionnez les œuvres à publier dans vos archives.',
    'Verbinde eine für Studio eingerichtete Website. Wähle die zu veröffentlichenden Werke im Archiv aus.'
  ],
  origin: ['Indirizzo del sito', 'Website address', 'Dirección del sitio', 'Adresse du site', 'Website-Adresse'],
  key: ['Chiave di pubblicazione', 'Publishing key', 'Clave de publicación', 'Clé de publication', 'Veröffentlichungsschlüssel'],
  keyHint: [
    'Usa la chiave di 64 caratteri esadecimali generata per questo sito. Studio la conserva nel portachiavi del sistema.',
    'Use the 64-character hexadecimal key created for this site. Studio saves it in the system keychain.',
    'Usa la clave hexadecimal de 64 caracteres creada para este sitio. Studio la guarda en el llavero del sistema.',
    'Utilisez la clé hexadécimale de 64 caractères créée pour ce site. Studio la conserve dans le trousseau du système.',
    'Gib den für diese Website erzeugten 64-stelligen Hexadezimalschlüssel ein. Studio speichert ihn im Schlüsselbund des Systems.'
  ],
  connect: ['Verifica e collega', 'Verify and connect', 'Verificar y conectar', 'Vérifier et connecter', 'Prüfen und verbinden'],
  disconnect: ['Scollega', 'Disconnect', 'Desconectar', 'Déconnecter', 'Trennen'],
  disconnectHint: [
    'Scollegando il sito interrompi gli aggiornamenti. Le opere già online resteranno visibili. Per ritirarle, disattivale prima nell’archivio e attendi conferma. Scollegare il sito?',
    'Disconnecting stops updates. Published artworks will stay online. To remove them, first switch them off in the archive and wait for confirmation. Disconnect this site?',
    'Al desconectar cesan las actualizaciones. Las obras publicadas seguirán visibles. Para retirarlas, desactívalas en el archivo y espera la confirmación. ¿Desconectar el sitio?',
    'La déconnexion interrompt les mises à jour. Les œuvres publiées resteront visibles. Pour les retirer, désactivez-les dans les archives et attendez la confirmation. Déconnecter ce site ?',
    'Beim Trennen enden die Aktualisierungen. Veröffentlichte Werke bleiben sichtbar. Zum Entfernen zuerst im Archiv ausschalten und die Bestätigung abwarten. Website trennen?'
  ],
  invalid: [
    'Controlla l’indirizzo HTTPS senza percorso e la chiave di pubblicazione.',
    'Check the HTTPS address without a path and the publishing key.',
    'Revisa la dirección HTTPS sin ruta y la clave de publicación.',
    'Vérifiez l’adresse HTTPS sans chemin et la clé de publication.',
    'Prüfe die HTTPS-Adresse ohne Pfad und den Veröffentlichungsschlüssel.'
  ],
  sync: ['Sincronizza ora', 'Sync now', 'Sincronizar ahora', 'Synchroniser', 'Jetzt synchronisieren'],
  progress: ['Sincronizzazione…', 'Syncing…', 'Sincronizando…', 'Synchronisation…', 'Synchronisierung…'],
  auto: [
    'Studio invia automaticamente le modifiche alle opere selezionate quando è aperto e connesso. Dopo un’interruzione riprende dalla coda locale.',
    'Studio automatically sends changes to selected works while open and online. After an interruption it resumes from the local queue.',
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
    'Il sito ha rifiutato la chiave. Controlla la configurazione del sito o ricollegalo con una chiave valida.',
    'The website rejected the key. Check the website settings or reconnect with a valid key.',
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
