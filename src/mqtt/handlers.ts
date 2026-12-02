import { verwerkBrouwStatus } from './brouwStatus.ts';
import { normaliseerMac, verwerkActuatorToestand, verwerkFout, verwerkInfo, verwerkMeting, verwerkStatus } from './devices.ts';
import { verwerkMelding } from './melding.ts';
import { verwerkAck } from './opdrachten.ts';
import { BACKEND_STATUS_ID, parseTopic } from './topics.ts';
import { verwerkVerslag } from './verslag.ts';

// Verwerkt één binnenkomend MQTT-bericht. retained = true als de broker het bericht aflevert als bewaarde kopie
// (net na het abonneren), niet als nieuw bericht.
export function handleMessage(topic: string, payload: string, retained = false): void {
  const { brouwerId, hoofdtype, naam } = parseTopic(topic);
  // brouw/status komt elke seconde; niet elk bericht loggen.
  if (!(hoofdtype === 'brouw' && naam === 'status')) {
    console.log(`Received message on topic: ${topic} with payload: ${payload}`);
  }

  if (brouwerId === BACKEND_STATUS_ID) return; // de eigen status van de back-end, via brouwer/+/status
  const mac = normaliseerMac(brouwerId);

  if (!mac) {
    console.warn(`[TOESTEL] "${brouwerId}" is geen geldig MAC-adres; ${topic} genegeerd`);
    return;
  }
  if (hoofdtype === 'info') verwerkInfo(mac, payload);
  else if (hoofdtype === 'status') verwerkStatus(mac, payload);
  else if (hoofdtype === 'sensor' && naam) verwerkMeting(mac, naam, payload);
  else if (hoofdtype === 'actuator' && naam) verwerkActuatorToestand(mac, naam, payload);
  else if (hoofdtype === 'fout') verwerkFout(mac, payload);
  else if (hoofdtype === 'ack') verwerkAck(mac, payload);
  else if (hoofdtype === 'brouw' && naam === 'verslag') {
    // Het verslag is retained: na een herstart van de back-end komt het laatste verslag opnieuw. Dat is al
    // verwerkt en mag geen nieuwe lopende sessie afsluiten.
    if (retained) console.log(`[VERSLAG] ${mac}: bewaard (retained) verslag, al verwerkt; genegeerd`);
    else verwerkVerslag(mac, payload);
  } else if (hoofdtype === 'brouw' && naam === 'melding') verwerkMelding(mac, payload);
  else if (hoofdtype === 'brouw' && naam === 'status') verwerkBrouwStatus(mac, payload);
}
