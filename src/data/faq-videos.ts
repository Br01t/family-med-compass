import type { LucideIcon } from "lucide-react";
import { Pill, Users, HeartPulse, Activity, FileText, Package, Smartphone } from "lucide-react";

// I file mp4/jpg sono import reali di src/assets/faq/*, esattamente come il video
// demo (src/assets/familymed-demo.mp4): Vite li tratta come asset con fingerprint
// nel nome file, quindi il browser puo' tenerli in cache indefinitamente tra un
// deploy e l'altro (cache-busting automatico quando il contenuto cambia).
// NB: prima puntavano ai riferimenti asset di Lovable (*.asset.json, risolti
// tramite il proxy interno /__l5e/assets-v1/...), che funziona solo dentro
// l'editor/preview di Lovable e dava 404 ovunque altrove.
// Per (ri)generare questi file: remotion/scripts/render-faq-assets.mjs

import v_faq_crea_terapia from "@/assets/faq/faq-crea-terapia.mp4";
import p_faq_crea_terapia from "@/assets/faq/faq-crea-terapia.webp";
import v_faq_invita_caregiver from "@/assets/faq/faq-invita-caregiver.mp4";
import p_faq_invita_caregiver from "@/assets/faq/faq-invita-caregiver.webp";
import v_faq_conferma_dose from "@/assets/faq/faq-conferma-dose.mp4";
import p_faq_conferma_dose from "@/assets/faq/faq-conferma-dose.webp";
import v_faq_parametri_vitali from "@/assets/faq/faq-parametri-vitali.mp4";
import p_faq_parametri_vitali from "@/assets/faq/faq-parametri-vitali.webp";
import v_faq_report_pdf from "@/assets/faq/faq-report-pdf.mp4";
import p_faq_report_pdf from "@/assets/faq/faq-report-pdf.webp";
import v_faq_installa_app from "@/assets/faq/faq-installa-app.mp4";
import p_faq_installa_app from "@/assets/faq/faq-installa-app.webp";
import v_faq_scorte from "@/assets/faq/faq-scorte.mp4";
import p_faq_scorte from "@/assets/faq/faq-scorte.webp";

export type FaqVideo = {
  id: string;
  title: string;
  category: string;
  short: string;
  duration: number;
  icon: LucideIcon;
  src: string;
  poster: string;
  transcript: string[];
};

export const FAQ_VIDEOS: FaqVideo[] = [
  {
    id: "faq-installa-app",
    title: "Come installare l'app sul telefono",
    category: "Installazione",
    short: "Aggiungi FamilyMed alla schermata Home da Safari (iPhone) o Chrome (Android).",
    duration: 22,
    icon: Smartphone,
    src: v_faq_installa_app,
    poster: p_faq_installa_app,
    transcript: [
      "Come installare l'app sul cellulare.",
      "Passaggio 1: Apri FamilyMed nel browser. Su iPhone usa Safari, su Android usa Chrome.",
      "Passaggio 2: iPhone: tocca «Condividi». È l'icona con la freccia verso l'alto. Se non la vedi, apri prima il menu ⋯",
      "Passaggio 3: Scegli «Aggiungi alla schermata Home». Scorri il menu, tocca la voce e conferma con «Aggiungi».",
      "Passaggio 4: Android: menu ⋮, «Installa app». Su alcuni telefoni la voce si chiama «Aggiungi a schermata Home».",
      "Passaggio 5: Apri l'app e attiva gli avvisi. Vai su Impostazioni, «Avvisi ad app chiusa». Fallo su ogni telefono che usi.",
      "FamilyMed è sulla tua Home!",
    ],
  },
  {
    id: "faq-crea-terapia",
    title: "Come creare una terapia",
    category: "Terapie",
    short: "Aggiungi un farmaco con dosaggio, orari e scorta iniziale.",
    duration: 22,
    icon: Pill,
    src: v_faq_crea_terapia,
    poster: p_faq_crea_terapia,
    transcript: [
      "Come creare una terapia.",
      "Passaggio 1: Apri «Terapie». Le crea il caregiver principale. Se non c'è, il paziente le inserisce da solo.",
      "Passaggio 2: Tocca «Aggiungi terapia». Il pulsante è in alto nella pagina Terapie.",
      "Passaggio 3: Inserisci il farmaco. Copia nome e dosaggio dalla ricetta o dalla confezione.",
      "Passaggio 4: Scegli orari e giorni. Decidi anche con quanto anticipo avvisare e dopo quanto la dose risulta dimenticata.",
      "Passaggio 5: Aggiungi la scorta e salva. Da quel momento partono i promemoria e la scorta scala a ogni conferma.",
      "Terapia attiva!",
    ],
  },
  {
    id: "faq-invita-caregiver",
    title: "Come invitare un caregiver",
    category: "Gruppo di cura",
    short: "Invita familiari o badanti con un codice, un link o un QR.",
    duration: 22,
    icon: Users,
    src: v_faq_invita_caregiver,
    poster: p_faq_invita_caregiver,
    transcript: [
      "Come invitare un caregiver.",
      "Passaggio 1: Apri la scheda del paziente. Se il paziente sei tu, vai su Account e cerca «Chi mi segue».",
      "Passaggio 2: Entra nel «Gruppo di cura». Qui vedi chi segue il paziente e con quale ruolo.",
      "Passaggio 3: Tocca «Genera codice». Il codice vale 24 ore e si usa una volta sola.",
      "Passaggio 4: Condividi codice, link o QR. Mandalo solo alla persona giusta: chi lo usa vede i dati del paziente.",
      "Passaggio 5: Gestisci ruoli e accessi. Puoi nominare un altro principale o togliere l'accesso quando vuoi.",
      "Famiglia collegata!",
    ],
  },
  {
    id: "faq-conferma-dose",
    title: "Come confermare una dose",
    category: "Paziente",
    short: "Conferma, rimanda o salta una dose.",
    duration: 19,
    icon: HeartPulse,
    src: v_faq_conferma_dose,
    poster: p_faq_conferma_dose,
    transcript: [
      "Come confermare una dose.",
      "Passaggio 1: Arriva il promemoria. Con l'app aperta suona la sveglia. Ad app chiusa arriva una notifica, se l'hai attivata.",
      "Passaggio 2: Tocca il pulsante grande. Un solo tocco su «Ho preso la medicina».",
      "Passaggio 3: Non ora? Rimanda o salta. Puoi rimandare una volta sola. Poi arriva un ultimo avviso.",
      "Passaggio 4: Chi ti segue lo sa. Vede chi ha confermato e a che ora. Se la dose è dimenticata riceve un avviso.",
      "Dose registrata!",
    ],
  },
  {
    id: "faq-parametri-vitali",
    title: "Come registrare i parametri vitali",
    category: "Diario salute",
    short: "Registra pressione, glicemia, peso e saturazione e leggi i trend.",
    duration: 19,
    icon: Activity,
    src: v_faq_parametri_vitali,
    poster: p_faq_parametri_vitali,
    transcript: [
      "Come registrare i parametri vitali.",
      "Passaggio 1: Apri «Parametri vitali». Pressione, glicemia, peso e saturazione. Con i piani Pro e Max.",
      "Passaggio 2: Scegli il parametro. L'unità di misura è già impostata.",
      "Passaggio 3: Inserisci i valori. Data e ora sono già compilate: cambiale se hai misurato prima.",
      "Passaggio 4: Guarda l'andamento. Media, confronto con il periodo prima e PDF da portare al medico.",
      "Parametro salvato!",
    ],
  },
  {
    id: "faq-report-pdf",
    title: "Come scaricare il report PDF",
    category: "Report",
    short: "Scarica lo storico in PDF a 7, 30 o 90 giorni (piani Pro e Max).",
    duration: 19,
    icon: FileText,
    src: v_faq_report_pdf,
    poster: p_faq_report_pdf,
    transcript: [
      "Come scaricare il report PDF.",
      "Passaggio 1: Apri «Storico & Report». Il paziente lo trova nella pagina Terapie.",
      "Passaggio 2: Scegli il periodo. Con il piano Free vedi 7 giorni. Con Pro e Max anche 30 e 90.",
      "Passaggio 3: Filtra se ti serve. Solo alcuni farmaci o solo alcuni stati: il PDF usa gli stessi filtri.",
      "Passaggio 4: Scarica il PDF. Aderenza, dettaglio giorno per giorno e per farmaco.",
      "PDF pronto!",
    ],
  },
  {
    id: "faq-scorte",
    title: "Come gestire le scorte di farmaci",
    category: "Scorte",
    short: "Registra le confezioni e ricevi l'avviso prima che finiscano.",
    duration: 19,
    icon: Package,
    src: v_faq_scorte,
    poster: p_faq_scorte,
    transcript: [
      "Come gestire le scorte di farmaci.",
      "Passaggio 1: Apri «Scorte». Vedi quante unità restano e per quanti giorni bastano.",
      "Passaggio 2: Hai comprato una confezione? Tocca «Confezione»: le unità si aggiungono a quelle rimaste.",
      "Passaggio 3: Il numero non torna? Correggilo da Terapie, «Modifica». Per unità perse o rotte usa Eccezioni.",
      "Passaggio 4: Sotto soglia ti avvisiamo. L'avviso arriva a chi segue il paziente, al massimo una volta al giorno.",
      "Scorta aggiornata!",
    ],
  },
];