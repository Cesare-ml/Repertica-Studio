import type { AppLanguage } from './i18n';

const labels = {
  journal: ['Registro di prova', 'Test journal', 'Registro de prueba', 'Journal de test', 'Testjournal'],
  orders: ['Ordini registrati', 'Recorded orders', 'Pedidos registrados', 'Commandes enregistrées', 'Erfasste Bestellungen'],
  originals: ['Originali', 'Originals', 'Originales', 'Originaux', 'Originale'],
  prints: ['Stampe', 'Prints', 'Estampas', 'Estampes', 'Drucke'],
  objects: ['Oggetti', 'Objects', 'Objetos', 'Objets', 'Objekte'],
  gross: ['Incasso simulato', 'Simulated payment', 'Cobro simulado', 'Encaissement simulé', 'Simulierter Zahlungseingang'],
  shipping: ['Spedizione addebitata', 'Shipping charged', 'Envío cobrado', 'Port facturé', 'Berechneter Versand'],
  postage: ['Costo di spedizione', 'Shipping cost', 'Coste del envío', 'Coût de livraison', 'Versandkosten'],
  fee: ['Commissioni', 'Fees', 'Comisiones', 'Commissions', 'Gebühren'],
  net: ['Dopo spedizione e commissioni', 'After shipping costs and fees', 'Tras el envío y las comisiones', 'Après livraison et commissions', 'Nach Versandkosten und Gebühren'],
  open: ['Prepara la registrazione', 'Review for recording', 'Preparar el registro', 'Préparer la saisie', 'Erfassung vorbereiten'],
  cancel: ['Annulla', 'Cancel', 'Cancelar', 'Annuler', 'Abbrechen'],
  recorded: ['Registrato in prova', 'Test entry saved', 'Registro de prueba guardado', 'Écriture de test enregistrée', 'Testeintrag gespeichert'],
  collector: ['Collezionista', 'Collector', 'Coleccionista', 'Collectionneur', 'Sammler'],
  choose: ['Scegli…', 'Choose…', 'Elegir…', 'Choisir…', 'Auswählen…'],
  newSample: ['Crea un collezionista di prova', 'Create a test collector', 'Crear coleccionista de prueba', 'Créer un collectionneur de test', 'Testsammler anlegen'],
  sample: ['Collezionista di prova', 'Test collector', 'Coleccionista de prueba', 'Collectionneur de test', 'Testsammler'],
  reuse: ['Riutilizza un numero di prova', 'Reuse a test collector number', 'Reutilizar un número de prueba', 'Réutiliser un numéro de test', 'Testnummer erneut verwenden'],
  archive: ['Scegli dall’archivio', 'Choose from archive', 'Elegir del archivo', 'Choisir dans les archives', 'Im Archiv auswählen'],
  search: ['Filtra per nome o ID', 'Filter by name or ID', 'Filtrar por nombre o ID', 'Filtrer par nom ou ID', 'Nach Name oder ID filtern'],
  first: ['Primi 40 risultati. Affina la ricerca.', 'First 40 results. Refine your search.', 'Primeros 40 resultados. Ajusta el filtro.', '40 premiers résultats. Précisez la recherche.', 'Erste 40 Treffer. Suche eingrenzen.'],
  missing: ['Collezionista non disponibile', 'Collector unavailable', 'Coleccionista no disponible', 'Collectionneur indisponible', 'Sammler nicht verfügbar'],
  isolation: [
    'Questa prova resta sul dispositivo. Vendite e collezionisti in archivio restano invariati.',
    'This test stays on this device. Sales and collectors in the archive stay unchanged.',
    'Esta prueba queda en el dispositivo. Las ventas y los coleccionistas del archivo siguen sin cambios.',
    'Ce test reste sur cet appareil. Les ventes et les collectionneurs des archives restent inchangés.',
    'Dieser Test bleibt auf dem Gerät. Verkäufe und Sammler im Archiv bleiben unverändert.'
  ],
  checked: [
    'Ho verificato che non ci siano conflitti con aste o accordi privati.',
    'I checked that there are no conflicts with auctions or private agreements.',
    'He comprobado que no haya conflictos con subastas ni acuerdos privados.',
    'J’ai vérifié l’absence de conflit avec les enchères et les accords privés.',
    'Ich habe geprüft, dass keine Konflikte mit Auktionen oder privaten Vereinbarungen bestehen.'
  ],
  save: ['Registra in prova', 'Save test entry', 'Guardar prueba', 'Enregistrer le test', 'Testeintrag speichern'],
  confirm: [
    'Confermi la registrazione nel registro di prova? L’archivio reale resterà invariato.',
    'Save this entry in the test journal? The real archive will stay unchanged.',
    '¿Guardar esta entrada en el registro de prueba? El archivo real seguirá sin cambios.',
    'Enregistrer cette écriture dans le journal de test ? Les archives réelles resteront inchangées.',
    'Diesen Eintrag im Testjournal speichern? Das echte Archiv bleibt unverändert.'
  ],
  review_changed: [
    'Registrazione sospesa. Verifica le opere segnalate e aggiorna gli ordini.',
    'Recording paused. Check the flagged works and refresh orders.',
    'Registro en pausa. Revisa las obras señaladas y actualiza los pedidos.',
    'Saisie suspendue. Vérifiez les œuvres signalées et actualisez les commandes.',
    'Erfassung pausiert. Prüfe die markierten Werke und aktualisiere die Bestellungen.'
  ],
  review_collector: [
    'Verifica il collezionista selezionato.',
    'Check the selected collector.',
    'Comprueba el coleccionista elegido.',
    'Vérifiez le collectionneur choisi.',
    'Prüfe den ausgewählten Sammler.'
  ],
  review_cost: [
    'Indica gli importi in euro da 0 a 999999,99, senza separatori delle migliaia.',
    'Enter amounts in euros from 0 to 999999.99 without thousands separators.',
    'Introduce importes en euros de 0 a 999999,99 sin separadores de miles.',
    'Indiquez les montants en euros de 0 à 999999,99 sans séparateur de milliers.',
    'Gib Eurobeträge von 0 bis 999999,99 ohne Tausendertrennzeichen ein.'
  ],
  review_conflict: [
    'Registrazione in conflitto. Aggiorna gli ordini e verifica il registro di prova.',
    'Conflicting entry. Refresh orders and check the test journal.',
    'Conflicto de registro. Actualiza los pedidos y comprueba el registro de prueba.',
    'Conflit de saisie. Actualisez les commandes et vérifiez le journal de test.',
    'Eintragskonflikt. Aktualisiere die Bestellungen und prüfe das Testjournal.'
  ],
  review_failed: [
    'Impossibile registrare la prova. Aggiorna gli ordini e riprova.',
    'Could not save this test entry. Refresh orders and try again.',
    'No se pudo guardar la prueba. Actualiza los pedidos y vuelve a intentarlo.',
    'Enregistrement impossible. Actualisez les commandes et réessayez.',
    'Testeintrag nicht gespeichert. Aktualisiere die Bestellungen und versuche es erneut.'
  ]
} as const satisfies Record<string, readonly [string,string,string,string,string]>;

export type ReviewLabel = keyof typeof labels;
export function shopReviewText(key:ReviewLabel, language:AppLanguage): string {
  return labels[key][({it:0,en:1,es:2,fr:3,de:4} as const)[language] ?? 1];
}
