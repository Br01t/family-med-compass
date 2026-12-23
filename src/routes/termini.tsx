import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { LEGAL_CONTACT } from "@/lib/legal-contact";
import { formatPrice, PLAN_LIMITS } from "@/lib/subscription";
import { PublicPageShell } from "@/components/public/PublicPageShell";

export const Route = createFileRoute("/termini")({
  head: () => ({
    meta: [
      { title: "Termini di Servizio — FamilyMed" },
      {
        name: "description",
        content:
          "Termini e condizioni d'uso di FamilyMed: obblighi, limitazioni di responsabilità e uso corretto dell'app.",
      },
    ],
  }),
  component: TermsPage,
});

function TermsPage() {
  return (
    <PublicPageShell currentPath="/termini">
      <div className="py-6 sm:py-8 max-w-3xl mx-auto">
        <Link
          to="/"
          className="mb-6 inline-flex items-center gap-2 text-sm text-stone-500 hover:text-emerald-800 transition-colors font-medium"
        >
          <ArrowLeft className="size-4" /> Torna alla home
        </Link>

        <article className="prose max-w-none rounded-3xl border border-stone-200/80 bg-white/85 p-6 sm:p-12 shadow-sm backdrop-blur-sm">
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-stone-900 italic">Termini di Servizio</h1>
          <p className="text-xs sm:text-sm text-stone-500 font-normal">Ultimo aggiornamento: 23 dicembre 2026</p>

          <h2>1. Oggetto</h2>
          <p>
            FamilyMed ("il Servizio") è un'applicazione di supporto alla gestione della terapia
            farmacologica domiciliare che consente al paziente di ricevere promemoria e al
            caregiver di monitorare l'aderenza alle cure. Utilizzando il Servizio si accettano
            integralmente i presenti Termini.
          </p>

          <div className="rounded-2xl border border-amber-500/40 bg-amber-50 p-4 sm:p-5 text-amber-800 my-6">
            <p className="m-0 text-sm sm:text-base font-bold text-amber-900">
              ⚠️ Avvertenza medica importante
            </p>
            <p className="m-0 mt-1.5 text-sm sm:text-base text-amber-800 leading-relaxed">
              FamilyMed <strong>non è un dispositivo medico</strong>, non fornisce diagnosi né
              consigli terapeutici e non sostituisce in alcun modo il parere di un medico o di un
              farmacista. In caso di emergenza chiamare il <strong>112</strong>. Non modificare mai
              autonomamente dosaggi o cure sulla base delle informazioni presenti nell'app.
            </p>
          </div>

          <h2>2. Registrazione e account</h2>
          <p>
            Per usare il Servizio è necessario creare un account fornendo dati veritieri, avere
            almeno 18 anni e mantenere riservate le credenziali di accesso. L'utente è responsabile
            di tutte le attività svolte con il proprio account.
          </p>

          <h2>3. Ruoli</h2>
          <ul>
            <li>
              <strong>Paziente:</strong> riceve i promemoria e conferma le dosi. Se ha un proprio account
              gestisce da solo terapie e scorte finché non c'è un caregiver principale; può
              riprendere la gestione e togliere l'accesso a chiunque lo segua in qualsiasi momento.
            </li>
            <li>
              <strong>Caregiver principale:</strong> chi aggiunge il paziente, oppure chi riceve la
              gestione dal paziente o da un altro principale; può modificare terapie, scorte e invitare altri caregiver. Chi ha creato il
              paziente resta sempre principale ed è il solo a poterlo eliminare.
            </li>
            <li>
              <strong>Caregiver secondario:</strong> visualizza lo stato e può confermare le dosi,
              ma non può modificare dosaggi né invitare altre persone.
            </li>
          </ul>

          <h2>4. Uso corretto</h2>
          <p>Sono vietate, tra le altre, le seguenti condotte:</p>
          <ul>
            <li>Inserimento di dati sanitari relativi a soggetti diversi dal titolare del profilo senza il loro consenso;</li>
            <li>Tentativi di accesso non autorizzato ad account di terzi;</li>
            <li>Uso automatizzato o reverse engineering del Servizio;</li>
            <li>Uso a scopo diagnostico o terapeutico professionale.</li>
          </ul>

          <h2>5. Limitazione di responsabilità</h2>
          <p>
            Nei limiti consentiti dalla legge, il fornitore del Servizio non risponde di danni
            diretti o indiretti derivanti da: (i) omessa o ritardata ricezione dei promemoria per
            cause tecniche (notifiche disattivate o bloccate dal telefono, risparmio energetico,
            assenza di rete, audio disattivato, dispositivo spento, servizi di notifica di terzi); (ii) inserimento di dati errati da parte dell'utente;
            (iii) decisioni terapeutiche prese sulla base delle informazioni dell'app.
          </p>
          <p>
            <strong>
              Il paziente e il caregiver restano gli unici responsabili della corretta assunzione
              dei farmaci.
            </strong>{" "}
            I promemoria sono un aiuto e non vanno usati come unico controllo per terapie in cui un
            ritardo o un errore può causare danni gravi.
          </p>
          <p>
            Nulla in questi Termini esclude o limita la responsabilità per dolo o colpa grave, per
            danni alla persona o i diritti che la legge riconosce ai consumatori, compresa la
            garanzia legale di conformità dei servizi digitali (artt. 135-octies e seguenti del
            Codice del consumo).
          </p>

          <h2>6. Proprietà intellettuale</h2>
          <p>
            Il codice, il marchio, la grafica e i contenuti del Servizio sono protetti da diritti
            di proprietà intellettuale del Titolare o dei rispettivi licenziatari.
          </p>

          <h2>7. Cancellazione dell'account</h2>
          <p>
            L'utente può in qualsiasi momento cancellare il proprio account dalla sezione
            Impostazioni. La cancellazione comporta l'eliminazione dei dati personali salvo
            obblighi di conservazione previsti dalla legge. Se c'è un abbonamento attivo viene
            chiuso subito e non ci sono altri addebiti: per usare il periodo già pagato conviene
            disdire e cancellare l'account alla scadenza.
          </p>

          <h2 id="vendita">8. Condizioni di vendita degli abbonamenti</h2>
          <h3>8.1 Venditore</h3>
          <p>
            {LEGAL_CONTACT.sellerName}, {LEGAL_CONTACT.legalForm}, {LEGAL_CONTACT.address}, P.IVA{" "}
            {LEGAL_CONTACT.vatNumber}, PEC {LEGAL_CONTACT.pec}, telefono {LEGAL_CONTACT.phone}, email{" "}
            {LEGAL_CONTACT.supportEmail}.
          </p>
          <h3>8.2 Piani e prezzi</h3>
          <p>
            Il piano Free è gratuito. I piani a pagamento, imposte incluse, costano: Pro{" "}
            {formatPrice(PLAN_LIMITS.pro.priceMonth)} al mese o {formatPrice(PLAN_LIMITS.pro.priceYear)}{" "}
            all'anno; Max {formatPrice(PLAN_LIMITS.max.priceMonth)} al mese o{" "}
            {formatPrice(PLAN_LIMITS.max.priceYear)} all'anno. Cosa comprende ogni piano è descritto nella{" "}
            <Link to="/prezzi">pagina Prezzi</Link>. Il piano è di chi lo acquista: vale per i pazienti di
            cui è titolare e, per quei pazienti, anche per i familiari invitati.
          </p>
          <h3>8.3 Acquisto e pagamento</h3>
          <p>
            Il contratto si conclude quando il pagamento va a buon fine; la conferma arriva via email.
            Il pagamento avviene con carta sulla pagina di Stripe. Il servizio parte subito, su
            richiesta espressa del cliente.
          </p>
          <h3>8.4 Durata, rinnovo e disdetta</h3>
          <p>
            L'abbonamento dura un mese o un anno e si rinnova per lo stesso periodo e allo stesso prezzo
            finché non viene disdetto. La disdetta è possibile fino al giorno della scadenza, dalla
            pagina Abbonamento o scrivendo a {LEGAL_CONTACT.supportEmail}: il piano resta attivo fino alla
            fine del periodo pagato. Per gli abbonamenti annuali inviamo un avviso via email almeno 30
            giorni prima della scadenza. Un nuovo prezzo si applica solo dal rinnovo successivo, con
            avviso di almeno 30 giorni e possibilità di disdire prima.
          </p>
          <h3>8.5 Cambio di piano</h3>
          <p>
            Il cambio vale subito. Passando a un piano più alto si paga la differenza per i giorni che
            restano; passando a uno più basso la parte non usata diventa credito per i pagamenti
            successivi. Se l'abbonamento viene chiuso, il credito residuo è rimborsato su richiesta.
          </p>
          <h3>8.6 Diritto di recesso (14 giorni)</h3>
          <p>
            Il consumatore può recedere entro 14 giorni dalla conclusione del contratto, senza dare
            spiegazioni. Il pulsante <strong>«Recedi dal contratto qui»</strong> si trova nella pagina{" "}
            <strong>Abbonamento</strong> dell'app (Impostazioni → Piano) per tutto il periodo; dopo la
            conferma si riceve una ricevuta con data e ora. In alternativa basta una dichiarazione
            esplicita a {LEGAL_CONTACT.supportEmail}, anche con il modulo tipo qui sotto.
          </p>
          <p>
            L'abbonamento si chiude subito e il rimborso parte entro 14 giorni, sullo stesso mezzo di
            pagamento e senza costi. Poiché il servizio inizia subito su richiesta del cliente,
            l'importo rimborsato è quello dei giorni non ancora usati.
          </p>
          <p>
            <em>
              Modulo tipo: «Con la presente comunico il recesso dal contratto di abbonamento FamilyMed.
              Concluso il: … Nome: … Email dell'account: … Data: …»
            </em>
          </p>
          <h3>8.7 Pagamenti non riusciti e contestazioni</h3>
          <p>
            Se un rinnovo non va a buon fine, il pagamento viene ritentato per alcuni giorni e il piano
            resta attivo nel frattempo; poi si passa a Free. Se un addebito viene contestato alla banca,
            l'abbonamento è chiuso e l'account non può fare nuovi acquisti finché la questione non è
            chiarita con l'assistenza.
          </p>
          <h3>8.8 Passaggio a un piano inferiore</h3>
          <p>
            Pazienti, terapie e caregiver oltre i limiti del nuovo piano vengono sospesi secondo le scelte
            dell'utente (in mancanza, restano attivi i più vecchi). Restano recuperabili per 30 giorni
            riattivando il piano, poi sono eliminati definitivamente. L'esportazione dei dati è sempre
            disponibile.
          </p>
          <h3>8.9 Reclami</h3>
          <p>
            Per qualsiasi problema scrivere a {LEGAL_CONTACT.supportEmail}. Il consumatore può anche
            rivolgersi a un organismo di risoluzione alternativa delle controversie (ADR); l'elenco è sul
            sito del Ministero delle Imprese e del Made in Italy.
          </p>

          <h2>9. Modifiche</h2>
          <p>
            I presenti Termini possono essere modificati; la nuova versione sarà notificata via
            email o all'interno dell'app almeno 15 giorni prima dell'entrata in vigore.
          </p>

          <h2>10. Legge applicabile e foro</h2>
          <p>
            I presenti Termini sono regolati dalla legge italiana. Per il consumatore è competente
            il foro del luogo di residenza o domicilio; negli altri casi il foro competente in via
            esclusiva è quello di <strong>Milano</strong>.
          </p>
        </article>

        <p className="mt-8 text-center text-sm text-stone-500">
          <Link to="/privacy" className="hover:text-emerald-800 underline transition-colors">Informativa Privacy</Link>
          {" · "}
          <Link to="/cookie" className="hover:text-emerald-800 underline transition-colors">Cookie Policy</Link>
        </p>
      </div>
    </PublicPageShell>
  );
}