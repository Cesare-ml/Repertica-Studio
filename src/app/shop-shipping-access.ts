import type { AppLanguage } from './i18n';
const labels={
  key:['Chiave spedizioni di prova','Test shipping key','Clave de envíos de prueba','Clé d’expédition test','Testversandschlüssel'],
  link:['Collega spedizioni','Link shipping','Conectar envíos','Activer les envois','Versand verbinden'],
  unlink:['Scollega spedizioni','Disconnect shipping','Desconectar envíos','Déconnecter les envois','Versand trennen'],
  approve:[
    'Confermi il collegamento per le spedizioni di prova? La chiave dedicata consente di aggiornare i colli del sito indicato.',
    'Connect test shipping? The dedicated key allows updates to parcels on the site below.',
    '¿Conectar envíos de prueba? La clave permite actualizar paquetes en el sitio indicado.',
    'Connecter les envois de test ? La clé permet de modifier les colis du site indiqué.',
    'Testversand verbinden? Der Schlüssel erlaubt Paketänderungen auf dieser Website.'
  ],
  forget:[
    'Rimuovere la chiave di spedizione da Studio? I colli restano sul sito.',
    'Remove the shipping key from Studio? Parcels stay on the site.',
    '¿Eliminar la clave de envíos de Studio? Los paquetes permanecen en el sitio.',
    'Retirer la clé des envois de Studio ? Les colis restent sur le site.',
    'Versandschlüssel aus Studio entfernen? Die Pakete bleiben auf der Website.'
  ],
  confirm:[
    'Confermi questa modifica sul sito di prova? Nessuna email sarà inviata.',
    'Confirm this update on the test site? No email will be sent.',
    '¿Confirmar el cambio en el sitio de prueba? No se enviará ningún correo.',
    'Confirmer la modification sur le site de test ? Aucun e-mail ne sera envoyé.',
    'Änderung auf der Testwebsite bestätigen? Es wird keine E-Mail versandt.'
  ],
  ship_key:[
    'Verifica la chiave dedicata alle spedizioni e il sito collegato. Per cambiare la chiave scollega le spedizioni.',
    'Check the shipping key and the linked site. Disconnect shipping to change keys.',
    'Comprueba la clave de envíos y el sitio. Desconecta los envíos para cambiar la clave.',
    'Vérifiez la clé et le site. Déconnectez les envois pour changer de clé.',
    'Versandschlüssel und Website prüfen. Zum Schlüsselwechsel den Versand trennen.'
  ],
  ship_conflict:[
    'Lo stato della spedizione è cambiato. Riaprila e controlla i colli prima di continuare.',
    'Shipment changed. Reopen it and check the parcels before continuing.',
    'El envío cambió. Ábrelo de nuevo y revisa los paquetes antes de continuar.',
    'L’envoi a changé. Rouvrez-le et vérifiez les colis avant de poursuivre.',
    'Versand geändert. Erneut öffnen und Pakete vor dem Fortfahren prüfen.'
  ],
  ship_invalid:[
    'Controlla quantità, esemplari e tracking. Riapri la spedizione per verificare lo stato sul sito.',
    'Check quantities, copy numbers and tracking. Reopen shipping to verify the current status.',
    'Revisa cantidades, copias y seguimiento. Abre el envío para verificar el estado actual.',
    'Vérifiez quantités, exemplaires et suivi. Rouvrez l’envoi pour vérifier son état.',
    'Mengen, Exemplare und Sendungsnummer prüfen. Versand erneut öffnen und Status prüfen.'
  ],
  ship_failed:[
    'Esito non verificato. Riapri la spedizione e controlla lo stato sul sito prima di riprovare.',
    'Result unconfirmed. Reopen shipping to check the site before trying again.',
    'Resultado sin confirmar. Abre el envío y revisa el sitio antes de intentarlo de nuevo.',
    'Résultat non confirmé. Rouvrez l’envoi et vérifiez son état avant de réessayer.',
    'Ergebnis unbestätigt. Vor erneutem Versuch Versand öffnen und Status prüfen.'
  ],
} as const;
export type ShippingLabel=keyof typeof labels;
export function shippingAccess(key:ShippingLabel,language:AppLanguage) {
  return labels[key][({it:0,en:1,es:2,fr:3,de:4} as const)[language]??1];
}
