import type { AppLanguage } from './i18n';

const labels={
  title:['Spedizione di prova','Test shipping','Envío de prueba','Envoi de test','Testversand'],
  read:['Apri spedizione','Open shipment','Abrir envío','Ouvrir l’envoi','Versand öffnen'],
  refresh:['Aggiorna spedizione','Refresh shipment','Actualizar envío','Actualiser l’envoi','Versand aktualisieren'],
  prepare:['Inizia preparazione','Start preparing','Iniciar preparación','Commencer la préparation','Vorbereitung starten'],
  pack:['Conferma imballaggio','Confirm packing','Confirmar embalaje','Confirmer l’emballage','Verpackung bestätigen'],
  ship:['Segna come spedito','Mark as shipped','Marcar como enviado','Marquer comme expédié','Als versandt markieren'],
  deliver:['Segna come consegnato','Mark as delivered','Marcar como entregado','Marquer comme livré','Als zugestellt markieren'],
  paid:['Pagato','Paid','Pagado','Payé','Bezahlt'],
  preparing:['In preparazione','Preparing','En preparación','En préparation','In Vorbereitung'],
  packed:['Imballato','Packed','Embalado','Emballé','Verpackt'],
  partial:['Spedizione parziale','Partially shipped','Envío parcial','Envoi partiel','Teilweise versandt'],
  shipped:['Spedito','Shipped','Enviado','Expédié','Versandt'],
  delivered:['Consegnato','Delivered','Entregado','Livré','Zugestellt'],
  repack:['Modifica colli','Edit parcels','Editar paquetes','Modifier les colis','Pakete bearbeiten'],
  cancel:['Annulla','Cancel','Cancelar','Annuler','Abbrechen'],
  count:['Numero di colli','Number of parcels','Número de paquetes','Nombre de colis','Anzahl der Pakete'],
  parcel:['Collo','Parcel','Paquete','Colis','Paket'],
  original:['Originale','Original','Original','Original','Original'],
  print:['Stampa','Print','Estampa','Estampe','Druck'],
  object:['Oggetto','Object','Objeto','Objet','Objekt'],
  carrier:['Corriere','Carrier','Transportista','Transporteur','Versanddienst'],
  tracking:['Codice di tracciamento','Tracking code','Código de seguimiento','Numéro de suivi','Sendungsnummer'],
  allocation:[
    'Inserisci le quantità per ogni collo. L’ultimo riceve il resto. Cambiando il numero di colli si riparte dalla proposta iniziale.',
    'Enter quantities for each parcel. The last gets the remainder. Changing the parcel count resets the suggested split.',
    'Indica las cantidades por paquete. El último recibe el resto. Al cambiar el número de paquetes se restablece la propuesta.',
    'Indiquez les quantités par colis. Le dernier reçoit le reste. Changer le nombre de colis réinitialise la proposition.',
    'Mengen pro Paket angeben. Der Rest kommt ins letzte Paket. Eine Änderung der Paketanzahl setzt die Aufteilung zurück.'
  ],
  checkQty:[
    'Usa quantità intere da zero al totale acquistato. Ogni collo deve contenere almeno un articolo.',
    'Use whole quantities from zero up to the number purchased. Each parcel needs at least one item.',
    'Usa cantidades enteras de cero al total comprado. Cada paquete necesita al menos un artículo.',
    'Utilisez des quantités entières entre zéro et le total acheté. Chaque colis doit contenir au moins un article.',
    'Ganze Zahlen von null bis zur gekauften Menge verwenden. Jedes Paket benötigt mindestens einen Artikel.'
  ],
  signatures:['Firme verificate','Signatures checked','Firmas verificadas','Signatures vérifiées','Unterschriften geprüft'],
  numbers:['Numeri delle copie verificati','Print numbers checked','Numeración verificada','Numéros des exemplaires vérifiés','Drucknummern geprüft'],
  certificates:['Certificati verificati','Certificates checked','Certificados verificados','Certificats vérifiés','Zertifikate geprüft'],
  packaged:['Contenuto e imballaggio verificati','Contents and packing checked','Contenido y embalaje verificados','Contenu et emballage vérifiés','Inhalt und Verpackung geprüft'],
  invalidTracking:[
    'Verifica corriere e codice. Usa un codice diverso per ogni collo, senza link.',
    'Check the carrier and code. Use a different code for each parcel and omit links.',
    'Verifica el transportista y el código. Usa un código distinto por paquete, sin enlaces.',
    'Vérifiez le transporteur et le numéro. Utilisez un numéro distinct par colis, sans lien.',
    'Versanddienst und Nummer prüfen. Pro Paket eine andere Nummer ohne Link verwenden.'
  ],
  notice:[
    'Usa dati fittizi. Le email restano bozze. Nessuna richiesta al corriere.',
    'Use sample data. Emails remain drafts. No carrier is contacted.',
    'Usa datos ficticios. Los correos quedan en borradores. No se contacta al transportista.',
    'Utilisez des données fictives. Les messages restent en brouillon. Aucun transporteur n’est contacté.',
    'Testdaten verwenden. E-Mails bleiben Entwürfe. Es wird kein Versanddienst kontaktiert.'
  ]
} as const satisfies Record<string,readonly [string,string,string,string,string]>;
export type ShippingLabel=keyof typeof labels;
export function shippingText(key:ShippingLabel,language:AppLanguage):string {
  return labels[key][({it:0,en:1,es:2,fr:3,de:4} as const)[language] ?? 1];
}
