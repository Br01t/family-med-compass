# Messa online: cosa fare, in ordine

Guida unica. Ogni punto rimanda al file con i dettagli. Fino al punto 9 il sito resta in manutenzione
(`MAINTENANCE_MODE = true` in `src/routes/__root.tsx`).

Comandi da eseguire nella cartella del progetto, su Terminale.

## 1. Sicurezza degli account (30 minuti)
- [ ] Cambia ogni password scritta in chiaro in note o chat. Usa un gestore di password.
- [ ] Verifica in due passaggi su GitHub, Supabase, Cloudflare, Stripe, Resend, Slack e sulla tua email.
- [ ] GitHub: il repository è **privato** (Settings > General, in fondo). Controlla chi vi ha accesso.
- [ ] Regione del database: oggi è **Londra (`eu-west-2`)**, fuori dall'UE, ma la home dichiara "Server in Unione Europea".
      Da risolvere prima di aprire: nuovo progetto in UE oppure testi corretti.
- [ ] Supabase > Authentication > Providers > Email: conferma email attiva, 8 caratteri con lettere e numeri.
- [ ] Supabase > Authentication > Attack Protection: captcha Turnstile attivo. La chiave pubblica va in `.env` come
      `VITE_TURNSTILE_SITE_KEY`, prima della build.
- [ ] Supabase > Advisors > Security: nessun errore.

La chiave `SUPABASE_SERVICE_ROLE_KEY` apre tutto il database. Sta solo in `.env` (che Git ignora), nei segreti di
Cloudflare e in quelli di GitHub. Se finisce altrove, rigenerala da Supabase.

## 2. Slack per errori e avvisi (10 minuti)
1. In Slack crea un canale **privato**, per esempio `#familymed-avvisi`.
2. https://api.slack.com/apps > Create New App > From scratch > scegli il tuo spazio di lavoro.
3. Incoming Webhooks > attiva > Add New Webhook > scegli il canale. Copia l'indirizzo
   `https://hooks.slack.com/services/...`: è un segreto, chi lo ha può scrivere nel canale.
4. Prova:
   ```bash
   curl -H 'Content-Type: application/json' -d '{"text":"Prova FamilyMed"}' 'https://hooks.slack.com/services/...'
   ```
5. Salvalo in due posti con lo stesso nome, `SLACK_ALERT_WEBHOOK_URL`:
   - Cloudflare: `npx wrangler@4 secret put SLACK_ALERT_WEBHOOK_URL`
   - GitHub: Settings > Secrets and variables > Actions > **Secrets**

| Arriva su Slack | Quando |
|---|---|
| Errore del server (pagamenti, notifiche, promemoria) | subito, al massimo uno l'ora per tipo |
| Una pagina si è rotta nel browser di un utente | uno l'ora per pagina, senza dati personali |
| Contestazione in banca o rimborso da valutare | ogni caso |
| App, database o promemoria fermi | ogni 30 minuti finché dura |
| Backup notturno non riuscito | ogni notte in cui succede |

GitHub, per conto suo, manda anche un'email se un'attività fallisce: si spegne da
GitHub > Settings > Notifications > Actions. Stripe, Supabase e Cloudflare mandano le loro email di servizio:
lasciale attive, riguardano incassi, sicurezza e scadenze.

## 3. Backup (45 minuti)
Segui `BACKUP.md`: chiave `age`, spazio su Cloudflare R2, valori su GitHub, prima copia, **prova di ripristino**.
Fai la prima copia **prima** del punto 6: è la tua rete di sicurezza se una migrazione va storta.
La chiave privata tienila in due posti. Senza, i backup non si aprono.

## 4. Salvare il codice su Git
```bash
git status                       # cosa è cambiato
git rm -r --cached test-results   # solo la prima volta: file di prova finito su Git per errore
git add -A
git status                       # NON devono comparire .env, .env.development.local, .dev.vars
git commit -m "Gestione autonoma del paziente, pagamenti, notifiche, sicurezza"
git push
```
Lovable è collegato a questo repository: non usare mai `git push --force`, `rebase` o `commit --amend` su commit
già inviati. Se `git push` viene rifiutato, qualcosa è cambiato su Lovable: `git pull --no-rebase`, poi di nuovo
`git push`.

Le attività di GitHub (backup, controllo) partono solo dopo questo passo.

## 5. Prova in locale (facoltativa ma consigliata, serve Docker)
```bash
npm install
npx supabase start
npx supabase db reset            # ricrea il database LOCALE da tutte le migrazioni
npm run test:unit
npm run test:security
```

## 6. Aggiornare il database online (migrazioni)
Il sito dev'essere in manutenzione e il backup fatto.
```bash
npx supabase login                               # solo la prima volta
npx supabase link --project-ref qdwadqkpobtxivlypbio
npx supabase migration list                      # confronta cartella e database online
npx supabase db push --dry-run                   # mostra cosa applicherà, senza farlo
npx supabase db push
```
- Nella lista, la colonna REMOTE vuota indica una migrazione da applicare. Mi aspetto vuote quelle che iniziano con
  `20261223`. Se ne vedi vuote di più vecchie **che online sono già applicate**, fermati: vanno segnate come fatte con
  `npx supabase migration repair --status applied <numero>`, altrimenti verrebbero rieseguite.
- Se un comando si ferma con un errore, la migrazione che ha fallito viene annullata: copia il messaggio e non
  riprovare a caso.
- Non cambiare più tabelle a mano dalla dashboard: `db push` smetterebbe di funzionare.
- Mai `supabase db reset --linked`: cancella il database online. Mai `supabase config push`.

| Migrazione | Cosa fa |
|---|---|
| `20261223000000` | accessi, dosi, scorte scalate una volta sola, consensi |
| `20261223010000` | verifica in due passaggi applicata dal database |
| `20261223020000` | abbonamenti |
| `20261223030000` | notifiche ad app chiusa |
| `20261223040000` | promemoria ai caregiver, ruoli, scorte |
| `20261223100000` | paziente che si gestisce da solo, uscita dal gruppo, mezze compresse, avvisi su Slack |

## 7. Pubblicare l'app su Cloudflare
Cloudflare è collegato a GitHub: **ogni `git push` pubblica da solo** in 1-2 minuti. Non serve `wrangler deploy`.
Se c'è una migrazione nuova, applicala (punto 6) **prima** del push.

Controllo: `npx wrangler@4 deployments list` (gli orari sono UTC: in Italia +1 d'inverno, +2 d'estate). Se dopo un
push non compare niente, la build è fallita: Cloudflare > Workers & Pages > family-med-compass > Deployments.

Le variabili `VITE_...` vengono lette durante la build di Cloudflare: si impostano in Settings > Builds, non in `.env`.

Segreti del server, una volta sola. I primi tre si leggono da `.env` senza mostrarli:
```bash
grep '^SUPABASE_URL=' .env | cut -d= -f2- | tr -d '"' | npx wrangler@4 secret put SUPABASE_URL
grep '^SUPABASE_PUBLISHABLE_KEY=' .env | cut -d= -f2- | tr -d '"' | npx wrangler@4 secret put SUPABASE_PUBLISHABLE_KEY
grep '^SUPABASE_SERVICE_ROLE_KEY=' .env | cut -d= -f2- | tr -d '"' | npx wrangler@4 secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler@4 secret put APP_URL
npx wrangler@4 secret put SLACK_ALERT_WEBHOOK_URL
```
Verifica: `<indirizzo>/api/health` deve rispondere `{"database":true,"scheduler":true,"push":true}`.
Poi quelli di `PUSH_SETUP.md`, `EMAIL_SETUP.md` e `STRIPE_SETUP.md` (prima con le chiavi di **test**).
`npx wrangler@4 secret list` mostra i nomi, mai i valori.

**Le prove di notifiche, registrazione e pagamenti richiedono la manutenzione spenta**: con la manutenzione accesa
nessuna pagina è raggiungibile, nemmeno per te.

Tornare alla versione precedente: `npx wrangler@4 rollback`. Riporta indietro l'app, **non** il database.

## 8. Collegare i servizi
- [ ] `PUSH_SETUP.md`: notifiche. Prova su un Android e un iPhone veri, app chiusa e telefono bloccato.
- [ ] `EMAIL_SETUP.md`: conferma registrazione, recupero password, ricevute.
- [ ] `STRIPE_SETUP.md`: tutta la tabella di prove del punto 5, in modalità test.
- [ ] GitHub > Actions > Variables: `APP_URL` con l'indirizzo del sito, accende il controllo ogni 30 minuti.
      Verifica che `<indirizzo>/api/health` risponda `200`.
- [ ] Minuti GitHub: il controllo usa circa 1.500 minuti al mese e un repository privato ne ha 2.000 gratuiti. Se
      usi Actions per altro, in `.github/workflows/monitor.yml` cambia `7,37 * * * *` in `7 * * * *` (ogni ora).

## 9. Aprire al pubblico
Solo quando i "Bloccanti" di `compliance/pre-launch-checklist.md` sono chiusi: dati legali in
`src/lib/legal-contact.ts`, legale, commercialista, contratti con i fornitori.
1. `MAINTENANCE_MODE = false` in `src/routes/__root.tsx`.
2. Commit e push: pubblica da solo.
3. Con tre account veri: il paziente si registra e aggiunge una terapia, invita un familiare, conferma una dose.

## Ogni volta che cambi qualcosa
1. Modifica, poi `npm run build` e `npm run test:unit`.
2. Se c'è un file nuovo in `supabase/migrations`: `npx supabase db push --dry-run`, poi `npx supabase db push`.
3. `git add -A`, `git commit -m "..."`, `git push`: pubblica da solo.

Una migrazione già applicata online non si modifica: se ne crea una nuova con `npx supabase migration new nome`.

## Controlli periodici
| Ogni quanto | Cosa |
|---|---|
| Ogni giorno | canale Slack |
| Ogni mese | GitHub > Actions: backup verdi; Supabase > Reports: spazio (500 MB) e traffico del piano Free |
| Ogni 3 mesi | prova di ripristino; `npm audit`; chi ha accesso a GitHub, Supabase, Cloudflare |
| Entro 72 ore da una violazione di dati | `compliance/SECURITY_INCIDENT.md`: notifica al Garante, se dovuta |
