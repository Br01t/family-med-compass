import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { LEGAL_CONTACT } from "@/lib/legal-contact";
import { PublicPageShell } from "@/components/public/PublicPageShell";

export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Informativa sulla Privacy — FamilyMed" },
      {
        name: "description",
        content:
          "Informativa privacy di FamilyMed ai sensi del GDPR (Reg. UE 2016/679) per il trattamento dei dati personali e sanitari.",
      },
    ],
  }),
  component: PrivacyPage,
});

function PrivacyPage() {
  return (
    <PublicPageShell currentPath="/privacy">
      <div className="py-6 sm:py-8 max-w-3xl mx-auto">
        <Link
          to="/"
          className="mb-6 inline-flex items-center gap-2 text-sm text-stone-500 hover:text-emerald-800 transition-colors font-medium"
        >
          <ArrowLeft className="size-4" /> Torna alla home
        </Link>

        <article className="prose max-w-none rounded-3xl border border-stone-200/80 bg-white/85 p-6 sm:p-12 shadow-sm backdrop-blur-sm">
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-stone-900 italic">Informativa sulla Privacy</h1>
          <p className="text-xs sm:text-sm text-stone-500 font-normal">
            Ultimo aggiornamento: 23 dicembre 2026 — Ai sensi degli artt. 13-14 del Regolamento
            UE 2016/679 (GDPR) e del D.lgs. 196/2003.
          </p>

          <h2>1. Titolare del trattamento</h2>
          <p>
            Il Titolare del trattamento è <strong>{LEGAL_CONTACT.sellerName}</strong>,{" "}
            {LEGAL_CONTACT.legalForm}, P.IVA {LEGAL_CONTACT.vatNumber}, con sede in {LEGAL_CONTACT.address}.
          </p>
          <p>
            Per esercitare i diritti previsti dal GDPR o per qualsiasi domanda sul trattamento dei dati
            è possibile scrivere a <strong>{LEGAL_CONTACT.privacyEmail}</strong> o alla PEC{" "}
            <strong>{LEGAL_CONTACT.pec}</strong>.
          </p>

          <h2>2. Categorie di dati trattati</h2>
          <ul>
            <li>
              <strong>Dati identificativi e di contatto:</strong> nome, cognome, email, ruolo
              (paziente o caregiver).
            </li>
            <li>
              <strong>Dati relativi alla salute (categoria particolare — art. 9 GDPR):</strong>
              nome dei farmaci, posologia, orari di assunzione, quantità in scorta, storico delle
              assunzioni (confermate, saltate, dimenticate), foto dei farmaci, scheda clinica (diagnosi,
              allergie, gruppo sanguigno, contatti di emergenza), parametri vitali, diario del benessere
              e sintomi, eventuali note del caregiver.
            </li>
            <li>
              <strong>Dati tecnici:</strong> log di autenticazione, token di sessione, informazioni
              di diagnostica dell'applicazione.
            </li>
            <li>
              <strong>Dati di acquisto (solo piani a pagamento):</strong> piano, date, stato
              dell'abbonamento, codice cliente Stripe, prova dell'accettazione delle condizioni ed
              eventuale recesso. I dati della carta sono raccolti da Stripe: FamilyMed non li vede e non
              li conserva.
            </li>
            <li>
              <strong>Dati per le notifiche ad app chiusa (solo se le attivi):</strong> indirizzo tecnico
              e chiavi di cifratura del browser o telefono.
            </li>
          </ul>

          <h2>3. Finalità e base giuridica</h2>
          <ul>
            <li>
              Erogazione del servizio (gestione terapie, promemoria, condivisione con i familiari) —
              art. 6.1.b GDPR (esecuzione del contratto) e art. 9.2.a GDPR (<strong>consenso
              esplicito</strong> per i dati sanitari).
            </li>
            <li>
              Vendita e gestione degli abbonamenti, conferme e avvisi di rinnovo — art. 6.1.b e 6.1.c
              GDPR.
            </li>
            <li>
              Notifiche ad app chiusa — art. 6.1.a e 9.2.a GDPR (consenso, dato dalle Impostazioni e
              revocabile nello stesso punto).
            </li>
            <li>
              Prevenzione di frodi e abusi nei pagamenti — legittimo interesse (art. 6.1.f GDPR).
            </li>
            <li>
              Adempimenti legali, fiscali e di sicurezza — art. 6.1.c GDPR.
            </li>
            <li>
              Statistiche interne aggregate e non identificative — legittimo interesse
              (art. 6.1.f GDPR).
            </li>
          </ul>
          <p>
            Il trattamento dei dati sanitari (nome dei farmaci, posologia, orari, storico
            assunzioni) è il cuore stesso del servizio richiesto: senza registrare questi dati,
            l'app non può funzionare. Per questo il consenso esplicito al trattamento dei dati
            sanitari è <strong>un prerequisito necessario per usare le funzioni di gestione
            terapie</strong> — non è possibile attivarle senza prestarlo, così come non è
            possibile creare un account senza accettare Termini e Privacy.
          </p>
          <p>
            L'utente può <strong>revocare il consenso in qualsiasi momento</strong> dalle
            impostazioni dell'account. La revoca non è retroattiva (non incide sulla liceità del
            trattamento già effettuato) ma comporta la disattivazione delle funzioni di gestione
            terapie, poiché quel trattamento non può più avvenire senza la relativa base
            giuridica; l'utente può comunque richiedere in qualsiasi momento l'esportazione o la
            cancellazione dei propri dati come descritto alla sezione 9.
          </p>

          <h2>4. Dati inseriti da un caregiver per conto di un'altra persona</h2>
          <p>
            In molti casi chi inserisce i dati sanitari di un paziente (nome dei farmaci,
            posologia, storico assunzioni) non è la persona a cui quei dati si riferiscono, ma un
            familiare o un caregiver che se ne prende cura — ad esempio un figlio che gestisce le
            terapie di un genitore anziano non autonomo nell'uso dell'app.
          </p>
          <p>
            In questi casi, al momento di aggiungere un nuovo paziente il caregiver deve
            dichiarare esplicitamente di avere titolo per farlo, in quanto genitore, tutore legale,
            amministratore di sostegno, oppure su indicazione diretta della persona interessata.
            Questa dichiarazione viene registrata con data, ora e riferimento al paziente per cui è
            stata resa, secondo lo stesso principio di responsabilizzazione (<em>accountability</em>)
            già applicato al consenso di registrazione (art. 7.1 GDPR).
          </p>
          <p>
            Il Titolare del trattamento non verifica autonomamente la veridicità di tale
            dichiarazione, che resta nella responsabilità di chi la rende. Un paziente maggiorenne
            e capace di intendere e di volere può in qualsiasi momento richiedere l'accesso, la
            rettifica o la cancellazione dei propri dati inseriti da un caregiver, oppure revocare
            l'autorizzazione, scrivendo agli indirizzi indicati alla sezione 1.
          </p>

          <h2>5. Modalità del trattamento</h2>
          <p>
            I dati sono trattati con strumenti elettronici, protetti da autenticazione JWT,
            Row-Level Security a livello di database e crittografia in transito (TLS). L'accesso ai
            dati di un paziente è consentito solo al paziente stesso e ai caregiver da lui
            autorizzati tramite codice invito familiare.
          </p>

          <h2>6. Destinatari e responsabili esterni</h2>
          <ul>
            <li>
              <strong>Supabase (Supabase Inc., USA/UE):</strong> hosting database, autenticazione e
              storage — Responsabile del trattamento ex art. 28 GDPR, coperto da SCC.
            </li>
            <li>
              <strong>Cloudflare (Cloudflare Inc., USA):</strong> CDN, hosting dell'applicazione
              e copie di sicurezza cifrate conservate nell'UE — coperto da SCC.
            </li>
            <li>
              <strong>Cloudflare Turnstile:</strong> verifica anti-bot nelle pagine di accesso e
              registrazione; tratta indirizzo IP e dati tecnici del browser.
            </li>
            <li>
              <strong>Stripe (Stripe Payments Europe Ltd., Irlanda):</strong> pagamenti. Riceve email,
              dati della carta e dell'acquisto; per antifrode e obblighi di legge agisce come titolare
              autonomo. <strong>Non riceve alcun dato sanitario.</strong>
            </li>
            <li>
              <strong>Resend (Resend, Inc., USA):</strong> invio delle email di servizio — tratta
              indirizzo email e testo del messaggio, senza dati sanitari; coperto da SCC.
            </li>
            <li>
              <strong>Servizi di notifica del tuo browser (Google, Apple, Mozilla o Microsoft)</strong>,
              solo se attivi gli avvisi ad app chiusa: consegnano il messaggio, che viaggia cifrato e
              può essere letto solo dal tuo dispositivo. Il testo è generico, salvo che tu scelga di
              mostrare il nome del farmaco.
            </li>
            <li>Familiari autorizzati dal paziente tramite codice invito.</li>
          </ul>

          <h2>7. Trasferimenti extra-UE</h2>
          <p>
            Eventuali trasferimenti verso paesi terzi avvengono sulla base delle Standard
            Contractual Clauses approvate dalla Commissione Europea.
          </p>

          <h2>8. Periodo di conservazione dei dati</h2>
          <p>
            I dati vengono conservati per il tempo necessario al servizio e poi eliminati automaticamente:
          </p>
          <ul>
            <li><strong>Dati account e profilo:</strong> conservati fino alla cancellazione dell'account da parte dell'utente.</li>
            <li><strong>Terapie e posologia attiva:</strong> conservate fino all'eliminazione manuale della terapia o dell'account.</li>
            <li><strong>Notifiche e alert:</strong> eliminate automaticamente dal database dopo <strong>14 giorni</strong>.</li>
            <li><strong>Log delle azioni familiari (Audit Log):</strong> eliminati automaticamente dopo <strong>90 giorni</strong>.</li>
            <li><strong>Storico assunzioni/eventi dosi passate:</strong> eliminati automaticamente dopo <strong>35 giorni</strong> con il piano Free e dopo <strong>180 giorni</strong> con i piani Pro e Max (i report PDF scaricati rimangono in possesso del paziente/caregiver). La percentuale mensile di aderenza resta fino alla cancellazione del paziente.</li>
            <li><strong>Parametri vitali:</strong> dettaglio completo per <strong>90 giorni</strong>, poi una misurazione al giorno fino a <strong>24 mesi</strong> (60 mesi con il piano Max).</li>
            <li><strong>Diario del benessere e movimenti di scorta:</strong> <strong>24 mesi</strong>.</li>
            <li><strong>Dispositivi per le notifiche:</strong> fino alla disattivazione, all'uscita dall'account o quando il dispositivo non risponde più. I messaggi in attesa sono eliminati appena inviati.</li>
            <li><strong>Dati di acquisto:</strong> stato dell'abbonamento fino alla cancellazione dell'account; documenti contabili <strong>10 anni</strong> (art. 2220 c.c.); ricevute di recesso anche dopo la cancellazione dell'account, per <strong>10 anni</strong>, per dimostrare l'adempimento.</li>
            <li><strong>Copie di sicurezza cifrate:</strong> <strong>30 giorni</strong>, poi eliminate. I dati cancellati dall'app spariscono dalle copie entro quel termine.</li>
            <li><strong>Dati sospesi dopo il passaggio a un piano inferiore:</strong> <strong>30 giorni</strong>, poi eliminati.</li>
          </ul>

          <h2>9. Diritti dell'interessato</h2>
          <p>
            L'utente può in ogni momento esercitare i diritti di accesso, rettifica, cancellazione,
            limitazione, opposizione e portabilità (artt. 15-22 GDPR), oltre al diritto di revocare
            il consenso e di proporre reclamo al <strong>Garante per la protezione dei dati
            personali</strong> (www.garanteprivacy.it).
          </p>

          <h2>10. Minori</h2>
          <p>
            L'account può essere creato solo da persone maggiorenni. Per pazienti minori l'account deve
            essere gestito da un genitore o tutore legale.
          </p>

          <h2>11. Modifiche</h2>
          <p>
            La presente informativa può essere aggiornata; le modifiche sostanziali saranno
            notificate all'interno dell'app.
          </p>
        </article>

        <p className="mt-8 text-center text-sm text-stone-500">
          <Link to="/termini" className="hover:text-emerald-800 underline transition-colors">Termini di Servizio</Link>
          {" · "}
          <Link to="/cookie" className="hover:text-emerald-800 underline transition-colors">Cookie Policy</Link>
        </p>
      </div>
    </PublicPageShell>
  );
}