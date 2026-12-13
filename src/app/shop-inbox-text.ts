import type { AppLanguage } from './i18n';

// As in site-publisher-text, keep the tester-only copy local to the pilot.
const labels = {
  confirm: [
    'Vuoi leggere gli ordini di prova da questo sito? Studio invierà la chiave di lettura solo a questo indirizzo.',
    'Read test orders from this site? Studio will send the read key only to this address.',
    '¿Leer los pedidos de prueba de este sitio? Studio enviará la clave de lectura solo a esta dirección.',
    'Lire les commandes de test de ce site ? Studio enverra la clé de lecture uniquement à cette adresse.',
    'Testbestellungen von dieser Website lesen? Studio sendet den Leseschlüssel nur an diese Adresse.'
  ],
  forget: [
    'Rimuovere la chiave degli ordini? Le copie locali restano separate dalle vendite. La pubblicazione continua.',
    'Remove the order key? Local copies remain separate from sales. Publishing continues.',
    '¿Eliminar la clave de pedidos? Las copias locales permanecen separadas de las ventas. La publicación continúa.',
    'Supprimer la clé des commandes ? Les copies locales restent séparées des ventes. La publication continue.',
    'Bestellschlüssel entfernen? Lokale Kopien bleiben von Verkäufen getrennt. Die Veröffentlichung läuft weiter.'
  ],
  title: ['Ordini di prova', 'Test orders', 'Pedidos de prueba', 'Commandes de test', 'Testbestellungen'],
  intro: [
    'Qui puoi verificare i pagamenti simulati. Le vendite e gli incassi in archivio restano invariati.',
    'Review simulated payments here. Sales and income in the archive stay unchanged.',
    'Revisa aquí los pagos simulados. Las ventas y los ingresos del archivo siguen sin cambios.',
    'Vérifiez ici les paiements simulés. Les ventes et recettes des archives restent inchangées.',
    'Hier kannst du simulierte Zahlungen prüfen. Verkäufe und Einnahmen im Archiv bleiben unverändert.'
  ],
  key: ['Chiave di lettura degli ordini', 'Order read key', 'Clave de lectura de pedidos', 'Clé de lecture des commandes', 'Leseschlüssel für Bestellungen'],
  hint: [
    'Usa la chiave dedicata agli ordini del sito collegato. Studio la conserva nel portachiavi di sistema.',
    'Use the dedicated order key for the linked website. Studio stores it in your system keychain.',
    'Usa la clave de pedidos del sitio vinculado. Studio la guarda en el llavero del sistema.',
    'Utilisez la clé des commandes du site associé. Studio la conserve dans le trousseau du système.',
    'Nutze den Bestellschlüssel der verbundenen Website. Studio speichert ihn im Schlüsselbund des Systems.'
  ],
  connect: ['Collega ordini', 'Connect orders', 'Conectar pedidos', 'Associer les commandes', 'Bestellungen verbinden'],
  disconnect: ['Scollega ordini', 'Disconnect orders', 'Desconectar pedidos', 'Dissocier les commandes', 'Bestellungen trennen'],
  refresh: ['Aggiorna ordini', 'Refresh orders', 'Actualizar pedidos', 'Actualiser les commandes', 'Bestellungen aktualisieren'],
  more: ['Ricevi i prossimi ordini', 'Fetch next orders', 'Recibir más pedidos', 'Recevoir les commandes suivantes', 'Weitere Bestellungen abrufen'],
  busy: ['Aggiornamento in corso…', 'Updating…', 'Actualizando…', 'Actualisation…', 'Aktualisierung läuft…'],
  synced: ['Ultimo aggiornamento', 'Last update', 'Última actualización', 'Dernière mise à jour', 'Letzte Aktualisierung'],
  count: ['Ordini in questa pagina', 'Orders on this page', 'Pedidos en esta página', 'Commandes sur cette page', 'Bestellungen auf dieser Seite'],
  empty: [
    'Nessun ordine di prova ricevuto.',
    'No test orders received.',
    'No se han recibido pedidos de prueba.',
    'Aucune commande de test reçue.',
    'Keine Testbestellungen erhalten.'
  ],
  latest: ['Più recenti', 'Most recent', 'Más recientes', 'Plus récentes', 'Neueste'],
  older: ['Ordini precedenti', 'Older orders', 'Pedidos anteriores', 'Commandes antérieures', 'Ältere Bestellungen'],
  order: ['Ordine', 'Order', 'Pedido', 'Commande', 'Bestellung'],
  original: ['Originale', 'Original', 'Original', 'Original', 'Original'],
  print: ['Stampa', 'Print', 'Estampa', 'Estampe', 'Druck'],
  object: ['Oggetto', 'Object', 'Objeto', 'Objet', 'Objekt'],
  source: ['Opera di origine', 'Source artwork', 'Obra de origen', 'Œuvre source', 'Quellwerk'],
  copies: ['Esemplari', 'Copies', 'Ejemplares', 'Exemplaires', 'Exemplare'],
  printHint: [
    'Le stampe lasciano invariata la disponibilità dell’originale.',
    'A print leaves the original’s availability unchanged.',
    'Las estampas mantienen la disponibilidad del original.',
    'Les estampes ne modifient pas la disponibilité de l’original.',
    'Drucke ändern die Verfügbarkeit des Originals nicht.'
  ],
  unlinked: [
    'Verifica il collegamento. Manca una pubblicazione confermata per questa opera.',
    'Check the link. This work has no confirmed publication.',
    'Revisa el enlace. Falta una publicación confirmada para esta obra.',
    'Vérifiez le lien. Aucune publication confirmée pour cette œuvre.',
    'Verknüpfung prüfen. Für dieses Werk fehlt eine bestätigte Veröffentlichung.'
  ],
  changed: [
    'Controlla la versione pubblicata. È cambiata dopo l’ordine.',
    'Check the published version. It changed after this order.',
    'Comprueba la versión publicada. Ha cambiado desde el pedido.',
    'Vérifiez la version publiée. Elle a changé depuis la commande.',
    'Veröffentlichte Version prüfen. Sie hat sich seit der Bestellung geändert.'
  ],
  unavailable: [
    'Verifica l’originale. Risulta indisponibile in archivio.',
    'Check the original. The archive lists it as unavailable.',
    'Comprueba el original. Figura como no disponible en el archivo.',
    'Vérifiez l’original. Il est indisponible dans les archives.',
    'Original prüfen. Es ist im Archiv als nicht verfügbar vermerkt.'
  ],
  subtotal: ['Articoli', 'Items', 'Artículos', 'Articles', 'Artikel'],
  shipping: ['Spedizione', 'Shipping', 'Envío', 'Livraison', 'Versand'],
  total: ['Totale simulato', 'Simulated total', 'Total simulado', 'Total simulé', 'Simulierte Summe'],
  shop_key: [
    'Verifica la chiave di lettura degli ordini e il sito collegato.',
    'Check the order read key and the linked website.',
    'Comprueba la clave de pedidos y el sitio vinculado.',
    'Vérifiez la clé des commandes et le site associé.',
    'Leseschlüssel und verbundene Website prüfen.'
  ],
  shop_conflict: [
    'I dati locali e quelli del negozio sono in conflitto. Verifica il registro di prova prima di riprovare.',
    'Local and shop records conflict. Check the test ledger before retrying.',
    'Los registros locales y los de la tienda difieren. Revisa el registro de pruebas antes de volver a intentarlo.',
    'Les données locales et celles de la boutique diffèrent. Vérifiez le registre de test avant de réessayer.',
    'Lokale und Shop-Daten widersprechen sich. Prüfe zuerst das Testprotokoll.'
  ],
  shop_invalid: [
    'Il sito ha restituito ordini non validi. Verifica la configurazione di prova.',
    'The site returned invalid orders. Check the test configuration.',
    'El sitio devolvió pedidos no válidos. Revisa la configuración de prueba.',
    'Le site a renvoyé des commandes invalides. Vérifiez la configuration de test.',
    'Die Website hat ungültige Bestellungen geliefert. Testkonfiguration prüfen.'
  ],
  network_unavailable: [
    'Servizio irraggiungibile. Verifica la connessione e riprova.',
    'Service unreachable. Check the connection and try again.',
    'Servicio inaccesible. Comprueba la conexión y vuelve a intentarlo.',
    'Service inaccessible. Vérifiez la connexion et réessayez.',
    'Dienst nicht erreichbar. Verbindung prüfen und erneut versuchen.'
  ],
  storage_unavailable: [
    'Impossibile accedere ai dati locali degli ordini o al portachiavi di sistema.',
    'Cannot access local order data or the system keychain.',
    'No se puede acceder a los pedidos locales o al llavero del sistema.',
    'Accès impossible aux commandes locales ou au trousseau du système.',
    'Kein Zugriff auf lokale Bestelldaten oder den Schlüsselbund.'
  ],
  shop_failed: [
    'Aggiornamento degli ordini interrotto. Riprova.',
    'Order update interrupted. Please try again.',
    'Actualización de pedidos interrumpida. Vuelve a intentarlo.',
    'Actualisation des commandes interrompue. Réessayez.',
    'Aktualisierung der Bestellungen unterbrochen. Erneut versuchen.'
  ]
} as const satisfies Record<string, readonly [string, string, string, string, string]>;

export type ShopLabel = keyof typeof labels;
export function shopInboxText(key: ShopLabel, language: AppLanguage): string {
  return labels[key][({ it: 0, en: 1, es: 2, fr: 3, de: 4 } as const)[language] ?? 1];
}
