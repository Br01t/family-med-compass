import type { TutorialProps } from "./Tutorial";

/** Testi dei tutorial. Le trascrizioni di src/data/faq-videos.ts devono dire le stesse cose. */
export const FAQ_VIDEOS: Record<string, TutorialProps> = {
  "faq-crea-terapia": {
    chip: "FAQ · Terapie",
    title: "Come creare",
    titleAccent: "una terapia",
    outro: "Terapia attiva!",
    steps: [
      {
        n: 1,
        caption: "Apri «Terapie»",
        detail: "Le crea il caregiver principale. Se non c'è, il paziente le inserisce da solo.",
        screen: {
          header: "Menu",
          sub: "Cosa vuoi fare?",
          rows: [
            { label: "Dashboard", sub: "Panoramica di oggi" },
            { label: "Terapie", sub: "Farmaci e orari", tone: "sage", target: true },
            { label: "Scorte", sub: "Unità rimanenti" },
            { label: "Parametri vitali", sub: "Pressione, glicemia…" },
          ],
        },
      },
      {
        n: 2,
        caption: "Tocca «Aggiungi terapia»",
        detail: "Il pulsante è in alto nella pagina Terapie.",
        screen: {
          header: "Terapie",
          sub: "2 terapie attive",
          cta: "+ Aggiungi terapia",
          tapCta: true,
          rows: [
            { label: "Cardioaspirina", sub: "100 mg · 08:00", tone: "clay" },
            { label: "Metformina", sub: "500 mg · 13:00 · 20:00", tone: "clay" },
          ],
        },
      },
      {
        n: 3,
        caption: "Inserisci il farmaco",
        detail: "Copia nome e dosaggio dalla ricetta o dalla confezione.",
        screen: {
          header: "Terapie",
          form: {
            title: "Nuova terapia",
            fields: [
              { label: "Paziente", value: "Mario Rossi", kind: "select" },
              { label: "Nome farmaco", value: "Lasix", kind: "input" },
              { label: "Dosaggio", value: "25 mg", kind: "input", target: true },
              { label: "Unità per dose", value: "1", kind: "input" },
            ],
          },
        },
      },
      {
        n: 4,
        caption: "Scegli orari e giorni",
        detail: "Decidi anche con quanto anticipo avvisare e dopo quanto la dose risulta dimenticata.",
        screen: {
          header: "Terapie",
          form: {
            title: "Orari e avvisi",
            fields: [
              { label: "Orari", value: "08:00 · 13:00", kind: "time" },
              { label: "Ricorrenza", value: "Ogni giorno", kind: "select", target: true },
              { label: "Avviso prima della dose", value: "10 minuti", kind: "select" },
              { label: "Dimenticata dopo (minuti)", value: "60", kind: "input" },
            ],
          },
        },
      },
      {
        n: 5,
        caption: "Aggiungi la scorta e salva",
        detail: "Da quel momento partono i promemoria e la scorta scala a ogni conferma.",
        screen: {
          header: "Terapie",
          form: {
            title: "Scorta e periodo",
            fields: [
              { label: "Data inizio", value: "Oggi", kind: "select" },
              { label: "Pillole/confezione", value: "30", kind: "input" },
              { label: "N° confezioni", value: "1", kind: "input" },
              { label: "Soglia allerta", value: "10", kind: "input" },
            ],
          },
          cta: "Salva terapia",
          tapCta: true,
        },
      },
    ],
  },

  "faq-invita-caregiver": {
    chip: "FAQ · Gruppo di cura",
    title: "Come invitare",
    titleAccent: "un caregiver",
    outro: "Famiglia collegata!",
    steps: [
      {
        n: 1,
        caption: "Apri la scheda del paziente",
        detail: "Se il paziente sei tu, vai su Account e cerca «Chi mi segue».",
        screen: {
          header: "Pazienti",
          sub: "Chi segui",
          rows: [
            { label: "Mario Rossi", sub: "1938 · 3 terapie", tone: "sage", target: true },
            { label: "Anna Bianchi", sub: "1945 · 1 terapia" },
          ],
        },
      },
      {
        n: 2,
        caption: "Entra nel «Gruppo di cura»",
        detail: "Qui vedi chi segue il paziente e con quale ruolo.",
        screen: {
          header: "Mario Rossi",
          sub: "Scheda paziente",
          rows: [
            { label: "Terapie di oggi", sub: "3 dosi programmate" },
            { label: "Timeline di oggi", sub: "2 conferme" },
            { label: "Gruppo di cura", sub: "2 persone", tone: "sage", target: true },
          ],
        },
      },
      {
        n: 3,
        caption: "Tocca «Genera codice»",
        detail: "Il codice vale 24 ore e si usa una volta sola.",
        screen: {
          header: "Gruppo di cura",
          sub: "2 persone",
          rows: [
            { label: "Lucia", sub: "Principale", tone: "sage" },
            { label: "Marco", sub: "Secondario" },
          ],
          cta: "Genera codice",
          tapCta: true,
        },
      },
      {
        n: 4,
        caption: "Condividi codice, link o QR",
        detail: "Mandalo solo alla persona giusta: chi lo usa vede i dati del paziente.",
        screen: {
          header: "Invito pronto",
          bigLabel: "CODICE",
          bigValue: "K7M42BXA",
          rows: [
            { label: "Copia link", sub: "Da inviare in privato", tone: "sage", target: true },
            { label: "Mostra QR Code", sub: "Da inquadrare con il telefono" },
          ],
        },
      },
      {
        n: 5,
        caption: "Gestisci ruoli e accessi",
        detail: "Puoi nominare un altro principale o togliere l'accesso quando vuoi.",
        screen: {
          header: "Gruppo di cura",
          sub: "3 persone",
          rows: [
            { label: "Giulia · Sorella", sub: "Appena entrata", tone: "sage" },
            { label: "Promuovi", sub: "Diventa principale", target: true },
            { label: "Rimuovi", sub: "Perde subito l'accesso", tone: "clay" },
          ],
        },
      },
    ],
  },

  "faq-conferma-dose": {
    chip: "FAQ · Paziente",
    title: "Come confermare",
    titleAccent: "una dose",
    outro: "Dose registrata!",
    steps: [
      {
        n: 1,
        caption: "Arriva il promemoria",
        detail: "Con l'app aperta suona la sveglia. Ad app chiusa arriva una notifica, se l'hai attivata.",
        screen: {
          header: "È ora",
          bigLabel: "ADESSO",
          bigValue: "08:00",
          rows: [{ label: "Cardioaspirina", sub: "100 mg · 1 unità", tone: "clay" }],
          cta: "Apri",
          tapCta: true,
        },
      },
      {
        n: 2,
        caption: "Tocca il pulsante grande",
        detail: "Un solo tocco su «Ho preso la medicina».",
        screen: {
          header: "Buongiorno, Mario",
          sub: "Cardioaspirina · 100 mg",
          bigLabel: "ADESSO",
          bigValue: "08:00",
          cta: "Ho preso la medicina",
          tapCta: true,
        },
      },
      {
        n: 3,
        caption: "Non ora? Rimanda o salta",
        detail: "Puoi rimandare una volta sola. Poi arriva un ultimo avviso.",
        screen: {
          header: "Cardioaspirina",
          sub: "Quando vuoi che te la ricordi?",
          rows: [
            { label: "10 min", tone: "sage", target: true },
            { label: "30 min" },
            { label: "1 ora" },
            { label: "Salta", sub: "La dose risulta non presa", tone: "clay" },
          ],
        },
      },
      {
        n: 4,
        caption: "Chi ti segue lo sa",
        detail: "Vede chi ha confermato e a che ora. Se la dose è dimenticata riceve un avviso.",
        screen: {
          header: "Oggi",
          sub: "Timeline di Mario",
          rows: [
            { label: "08:02 · Presa", sub: "Cardioaspirina", tone: "sage", target: true },
            { label: "13:00 · Programmata", sub: "Metformina", tone: "amber" },
          ],
        },
      },
    ],
  },

  "faq-parametri-vitali": {
    chip: "FAQ · Piani Pro e Max",
    title: "Come registrare",
    titleAccent: "i parametri vitali",
    outro: "Parametro salvato!",
    steps: [
      {
        n: 1,
        caption: "Apri «Parametri vitali»",
        detail: "Pressione, glicemia, peso e saturazione. Con i piani Pro e Max.",
        screen: {
          header: "Menu",
          rows: [
            { label: "Terapie", sub: "Farmaci e orari" },
            { label: "Parametri vitali", sub: "Misure e andamento", tone: "sage", target: true },
            { label: "Storico & Report", sub: "Aderenza e PDF" },
          ],
        },
      },
      {
        n: 2,
        caption: "Scegli il parametro",
        detail: "L'unità di misura è già impostata.",
        screen: {
          header: "Tipo parametro",
          rows: [
            { label: "Pressione arteriosa", sub: "mmHg", tone: "clay", target: true },
            { label: "Glicemia", sub: "mg/dL" },
            { label: "Peso", sub: "kg" },
            { label: "Saturazione", sub: "%" },
          ],
        },
      },
      {
        n: 3,
        caption: "Inserisci i valori",
        detail: "Data e ora sono già compilate: cambiale se hai misurato prima.",
        screen: {
          header: "Parametri vitali",
          form: {
            title: "Pressione arteriosa",
            fields: [
              { label: "Sistolica (mmHg)", value: "128", kind: "input" },
              { label: "Diastolica (mmHg)", value: "82", kind: "input" },
              { label: "Battito (opzionale)", value: "72", kind: "input" },
              { label: "Data e ora", value: "Oggi, 09:15", kind: "time" },
            ],
          },
          cta: "Registra misurazione",
          tapCta: true,
        },
      },
      {
        n: 4,
        caption: "Guarda l'andamento",
        detail: "Media, confronto con il periodo prima e PDF da portare al medico.",
        screen: {
          header: "Andamento",
          sub: "Ultimi 30 giorni",
          rows: [
            { label: "Media 126/80", sub: "mmHg", tone: "sage" },
            { label: "▼ 4 mmHg", sub: "Rispetto a prima", tone: "sage" },
            { label: "PDF completo", sub: "Da stampare o inviare", target: true },
          ],
        },
      },
    ],
  },

  "faq-report-pdf": {
    chip: "FAQ · Piani Pro e Max",
    title: "Come scaricare",
    titleAccent: "il report PDF",
    outro: "PDF pronto!",
    steps: [
      {
        n: 1,
        caption: "Apri «Storico & Report»",
        detail: "Il paziente lo trova nella pagina Terapie.",
        screen: {
          header: "Menu",
          rows: [
            { label: "Scorte", sub: "Unità rimanenti" },
            { label: "Storico & Report", sub: "Aderenza e PDF", tone: "sage", target: true },
          ],
        },
      },
      {
        n: 2,
        caption: "Scegli il periodo",
        detail: "Con il piano Free vedi 7 giorni. Con Pro e Max anche 30 e 90.",
        screen: {
          header: "Storico & Report",
          sub: "Mario Rossi",
          rows: [
            { label: "7 giorni" },
            { label: "30 giorni", tone: "sage", target: true },
            { label: "90 giorni" },
          ],
        },
      },
      {
        n: 3,
        caption: "Filtra se ti serve",
        detail: "Solo alcuni farmaci o solo alcuni stati: il PDF usa gli stessi filtri.",
        screen: {
          header: "Storico & Report",
          form: {
            title: "Filtri",
            sub: "Valgono anche per il PDF",
            fields: [
              { label: "Terapie", value: "", kind: "chips", options: ["Cardioaspirina", "Metformina"] },
              { label: "Stato", value: "", kind: "chips", options: ["Dimenticate", "Confermate"], target: true },
            ],
          },
        },
      },
      {
        n: 4,
        caption: "Scarica il PDF",
        detail: "Aderenza, dettaglio giorno per giorno e per farmaco.",
        screen: {
          header: "Aderenza",
          bigLabel: "ULTIMI 30 GIORNI",
          bigValue: "94%",
          rows: [{ label: "78 dosi prese", sub: "5 dimenticate", tone: "sage" }],
          cta: "Scarica PDF 30gg",
          tapCta: true,
        },
      },
    ],
  },

  "faq-scorte": {
    chip: "FAQ · Scorte",
    title: "Come gestire",
    titleAccent: "le scorte di farmaci",
    outro: "Scorta aggiornata!",
    steps: [
      {
        n: 1,
        caption: "Apri «Scorte»",
        detail: "Vedi quante unità restano e per quanti giorni bastano.",
        screen: {
          header: "Menu",
          rows: [
            { label: "Terapie", sub: "Farmaci e orari" },
            { label: "Scorte", sub: "Unità rimanenti", tone: "sage", target: true },
          ],
        },
      },
      {
        n: 2,
        caption: "Hai comprato una confezione?",
        detail: "Tocca «Confezione»: le unità si aggiungono a quelle rimaste.",
        screen: {
          header: "Scorte",
          sub: "Mario Rossi",
          rows: [{ label: "Cardioaspirina", sub: "6 rimaste · circa 6 giorni", tone: "amber" }],
          cta: "+ Confezione",
          tapCta: true,
        },
      },
      {
        n: 3,
        caption: "Il numero non torna?",
        detail: "Correggilo da Terapie, «Modifica». Per unità perse o rotte usa Eccezioni.",
        screen: {
          header: "Terapie",
          form: {
            title: "Cardioaspirina",
            fields: [
              { label: "Unità rimaste ora", value: "34", kind: "input", target: true },
              { label: "Soglia allerta", value: "10", kind: "input" },
            ],
          },
          cta: "Salva modifiche",
        },
      },
      {
        n: 4,
        caption: "Sotto soglia ti avvisiamo",
        detail: "L'avviso arriva a chi segue il paziente, al massimo una volta al giorno.",
        screen: {
          header: "Notifiche",
          rows: [
            { label: "Scorta bassa", sub: "Cardioaspirina · 10 unità", tone: "clay", target: true },
          ],
        },
      },
    ],
  },

  "faq-installa-app": {
    chip: "FAQ · Installazione",
    title: "Come installare l'app",
    titleAccent: "sul cellulare",
    outro: "FamilyMed è sulla tua Home!",
    steps: [
      {
        n: 1,
        caption: "Apri FamilyMed nel browser",
        detail: "Su iPhone usa Safari, su Android usa Chrome.",
        screen: {
          header: "Browser",
          rows: [
            { label: "Safari", sub: "iPhone e iPad", tone: "sage", target: true },
            { label: "Chrome", sub: "Android", tone: "sage" },
          ],
        },
      },
      {
        n: 2,
        caption: "iPhone: tocca «Condividi»",
        detail: "È l'icona con la freccia verso l'alto. Se non la vedi, apri prima il menu ⋯",
        screen: {
          header: "Safari",
          rows: [
            { label: "Condividi ↑", sub: "Tocca qui", tone: "sage", target: true },
            { label: "Segnalibri" },
            { label: "Schede" },
          ],
        },
      },
      {
        n: 3,
        caption: "Scegli «Aggiungi alla schermata Home»",
        detail: "Scorri il menu, tocca la voce e conferma con «Aggiungi».",
        screen: {
          header: "Condividi",
          rows: [
            { label: "Aggiungi ai preferiti" },
            { label: "Aggiungi alla schermata Home", tone: "sage", target: true },
          ],
        },
      },
      {
        n: 4,
        caption: "Android: menu ⋮, «Installa app»",
        detail: "Su alcuni telefoni la voce si chiama «Aggiungi a schermata Home».",
        screen: {
          header: "Chrome ⋮",
          rows: [
            { label: "Nuova scheda" },
            { label: "Installa app", tone: "sage", target: true },
            { label: "Cronologia" },
          ],
        },
      },
      {
        n: 5,
        caption: "Apri l'app e attiva gli avvisi",
        detail: "Vai su Impostazioni, «Avvisi ad app chiusa». Fallo su ogni telefono che usi.",
        screen: {
          header: "Impostazioni",
          rows: [
            { label: "Avvisi ad app chiusa", sub: "Attiva su questo dispositivo", tone: "sage", target: true },
            { label: "App installata", sub: "Si apre a schermo intero" },
          ],
        },
      },
    ],
  },
};
