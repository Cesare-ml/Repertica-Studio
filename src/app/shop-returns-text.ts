import type { AppLanguage } from './i18n';

const labels={
  title:['Resi e rimborsi di prova','Test returns and refunds','Devoluciones y reembolsos de prueba','Retours et remboursements de test','Rückgaben und Erstattungen im Test'],
  key:['Chiave post-vendita di prova','Test after-sales key','Clave de posventa de prueba','Clé après-vente de test','Testschlüssel für den Kundendienst'],
  link:['Collega post-vendita','Connect after-sales','Conectar posventa','Connecter le SAV','Kundendienst verbinden'],
  unlink:['Scollega post-vendita','Disconnect after-sales','Desconectar posventa','Déconnecter le SAV','Kundendienst trennen'],
  read:['Apri resi e rimborsi','Open returns and refunds','Abrir devoluciones y reembolsos','Voir retours et remboursements','Rückgaben und Erstattungen öffnen'],
  refresh:['Aggiorna','Refresh','Actualizar','Actualiser','Aktualisieren'],
  approve:['Collegare la chiave per resi e rimborsi di prova?','Connect the key for test returns and refunds?','¿Conectar la clave de devoluciones y reembolsos de prueba?','Connecter la clé des retours et remboursements de test ?','Schlüssel für Testrückgaben und Erstattungen verbinden?'],
  forget:['Rimuovere la chiave da Studio? Lo storico resta sul sito.','Remove the key from Studio? History stays on the site.','¿Quitar la clave de Studio? El historial sigue en el sitio.','Retirer la clé de Studio ? L’historique reste sur le site.','Schlüssel aus Studio entfernen? Der Verlauf bleibt auf der Website.'],
  confirm:['Confermi la modifica sul sito di prova? Nessun movimento di denaro.','Confirm this change on the test site? No money will move.','¿Confirmar este cambio de prueba? No se moverá dinero.','Confirmer cette modification de test ? Aucun transfert d’argent.','Änderung auf der Testseite bestätigen? Kein Geldtransfer.'],
  notice:[
    'Simulazione. Il rimborso lascia il pezzo fuori vendita. Controlla il pezzo e conferma separatamente il rientro in magazzino.',
    'Simulation. Refunding a piece keeps it off sale. Inspect it and confirm restocking separately.',
    'Simulación. El reembolso mantiene la pieza fuera de la venta. Revísala y confirma su reposición por separado.',
    'Simulation. La pièce remboursée reste hors vente. Vérifiez-la et confirmez séparément son retour en stock.',
    'Simulation. Erstattete Stücke bleiben gesperrt. Stück prüfen und die Wiedereinlagerung separat bestätigen.'
  ],
  initial:['Prima dei rimborsi','Before refunds','Antes de reembolsos','Avant remboursements','Vor Erstattungen'],
  refunded:['Rimborsi simulati','Simulated refunds','Reembolsos simulados','Remboursements simulés','Simulierte Erstattungen'],
  net:['Dopo rimborsi, spedizione e commissioni','After refunds, postage and fees','Tras reembolsos, envío y comisiones','Après remboursements, port et commissions','Nach Erstattungen, Versand und Gebühren'],
  line:['Articolo o spedizione','Item or shipping','Artículo o envío','Article ou livraison','Artikel oder Versand'],
  shipping:['Spedizione','Shipping','Envío','Livraison','Versand'],
  unit:['Esemplare','Copy','Ejemplar','Exemplaire','Exemplar'],
  balance:['Ancora rimborsabile','Refundable balance','Saldo reembolsable','Solde remboursable','Noch erstattbar'],
  amount:['Importo da rimborsare','Refund amount','Importe a reembolsar','Montant à rembourser','Erstattungsbetrag'],
  refund:['Simula rimborso','Simulate refund','Simular reembolso','Simuler un remboursement','Erstattung simulieren'],
  cancel:['Annulla l’intero ordine e rimborsa il residuo','Cancel the whole order and refund the balance','Cancelar el pedido completo y reembolsar el saldo','Annuler toute la commande et rembourser le solde','Ganze Bestellung stornieren und Rest erstatten'],
  return:['Apri reso','Start return','Abrir devolución','Ouvrir un retour','Rückgabe starten'],
  lost:['Segna come smarrito','Mark as lost','Marcar como perdido','Signaler la perte','Als verloren melden'],
  intact:['Ho controllato il pezzo rientrato. È integro.','I checked the returned piece. It is intact.','He revisado la pieza devuelta. Está intacta.','J’ai vérifié la pièce retournée. Elle est intacte.','Rückgabe geprüft. Stück ist intakt.'],
  damaged:['Ho controllato il pezzo rientrato. È danneggiato.','I checked the returned piece. It is damaged.','He revisado la pieza devuelta. Está dañada.','J’ai vérifié la pièce retournée. Elle est endommagée.','Rückgabe geprüft. Stück ist beschädigt.'],
  retire:['Ritira definitivamente','Retire permanently','Retirar definitivamente','Retirer définitivement','Dauerhaft aussondern'],
  restock:['Conferma rientro in magazzino','Confirm restocking','Confirmar reposición','Confirmer la remise en stock','Wiedereinlagerung bestätigen'],
  inquiry:['L’originale torna disponibile solo su richiesta.','The original returns to inquiry only.','El original vuelve a estar disponible solo por consulta.','L’original redevient disponible uniquement sur demande.','Original wieder nur auf Anfrage verfügbar.'],
  cancelled:['Ordine annullato. Spedizione bloccata.','Order cancelled. Shipping blocked.','Pedido cancelado. Envío bloqueado.','Commande annulée. Envoi bloqué.','Bestellung storniert. Versand gesperrt.'],
  history:['Storico dell’ordine','Order history','Historial del pedido','Historique de commande','Bestellverlauf'],
  sold:['Venduto','Sold','Vendido','Vendu','Verkauft'],
  e_return:['Reso aperto','Return opened','Devolución abierta','Retour ouvert','Rückgabe eröffnet'],
  e_lost:['Smarrito','Lost','Perdido','Perdu','Verloren'],
  e_intact:['Verificato integro','Inspected, intact','Revisado, intacto','Vérifié, intact','Geprüft, intakt'],
  e_damaged:['Danneggiato','Damaged','Dañado','Endommagé','Beschädigt'],
  e_retire:['Ritirato definitivamente','Retired permanently','Retirado definitivamente','Retiré définitivement','Dauerhaft ausgesondert'],
  e_restock:['Rientrato in magazzino','Restocked','Repuesto','Remis en stock','Wieder eingelagert'],
  e_refund:['Rimborso di prova','Test refund','Reembolso de prueba','Remboursement de test','Testerstattung'],
  e_cancel:['Ordine annullato','Order cancelled','Pedido cancelado','Commande annulée','Bestellung storniert'],
  return_key:['Controlla la chiave post-vendita e il sito.','Check the after-sales key and site.','Verifica la clave de posventa y el sitio.','Vérifiez la clé du SAV et le site.','Schlüssel und Website prüfen.'],
  return_invalid:['Dati non validi. Riapri e verifica il dettaglio.','Invalid data. Reopen and check details.','Datos no válidos. Vuelve a abrir y verifica los detalles.','Données invalides. Rouvrez et vérifiez le détail.','Ungültige Daten. Erneut öffnen und Details prüfen.'],
  return_conflict:['Lo stato è cambiato. Riapri e verifica lo storico.','Status changed. Reopen and check history.','El estado cambió. Reabre y revisa el historial.','État modifié. Rouvrez et vérifiez l’historique.','Status geändert. Erneut öffnen und Verlauf prüfen.'],
  return_failed:['Esito incerto. Riapri e controlla lo storico prima di riprovare.','Result unclear. Reopen and verify history before trying again.','Resultado incierto. Reabre y revisa el historial antes de reintentar.','Résultat incertain. Rouvrez et vérifiez l’historique avant de réessayer.','Ergebnis unklar. Vor erneutem Versuch Verlauf prüfen.']
} as const;
export type ReturnLabel=keyof typeof labels;
export function returnText(key:ReturnLabel,language:AppLanguage) {
  return labels[key][({it:0,en:1,es:2,fr:3,de:4} as const)[language]??1];
}
