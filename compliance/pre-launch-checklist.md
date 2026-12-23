# Checklist prima della vendita

Aggiornata il 23/12/2026. L'app resta in manutenzione (`MAINTENANCE_MODE = true` in
`src/routes/__root.tsx`) finché i punti "Bloccanti" non sono chiusi.

## Messa online
Passi, comandi e ordine sono in `MESSA_ONLINE.md`.

Dopo la prima migrazione, far ricontrollare agli utenti le scorte: ogni dose confermata le scalava due volte
e i valori passati non si possono ricostruire in automatico.

## Bloccanti
- [ ] Dati del titolare e venditore: tutti in `src/lib/legal-contact.ts`.
- [x] Pagamenti Stripe: codice pronto e provato con uno Stripe finto.
- [ ] Stripe: account collegato e tabella di prove del punto 5 di `STRIPE_SETUP.md` superata in modalità test.
- [x] Condizioni di vendita nei Termini (sezione 8): bozza completa.
- [ ] Condizioni di vendita, recesso e avvisi di rinnovo (anche per i mensili) riviste da un legale.
- [ ] Commercialista: regime IVA, vendite a clienti di altri Paesi UE, fatture o corrispettivi.
- [ ] Parere legale: qualifica di dispositivo medico (MDR), consenso per persone non autonome, obbligo di DPO.
- [ ] DPIA firmata (oggi è una bozza) e contratti DPA con Supabase, Cloudflare, Stripe e Resend.
- [x] Promemoria ad app chiusa: codice pronto (`PUSH_SETUP.md`).
- [ ] Notifiche provate su un Android e un iPhone veri, con app chiusa e telefono bloccato.
- [x] Backup cifrato: script pronto e ripristino provato in locale.
- [ ] Backup attivato e **ripristino provato davvero** su un progetto vuoto (`BACKUP.md`).
- [ ] Controllo del servizio e canale Slack attivati (`MESSA_ONLINE.md`, punto 2).
- [ ] Password condivise in chiaro cambiate; MFA attiva su Supabase, Cloudflare e GitHub.

## Da verificare online
- [ ] Regione del progetto Supabase in UE (la home lo afferma).
- [ ] Captcha attivo e `VITE_TURNSTILE_SITE_KEY` impostata; password minima 8 caratteri con lettere e numeri.
- [ ] SMTP proprio e URL di ritorno (vedi `EMAIL_SETUP.md`).
- [ ] Bucket Storage privati; Security Advisor di Supabase senza errori.
- [x] Video tutorial e video della home rifatti sulle schermate attuali.
- [ ] Contatti reali in `SECURITY_INCIDENT.md`.
- [ ] Prove del consenso: `retention-policy.md` dice "account + 10 anni", ma `delete_my_account()` le cancella subito. Decidere con il legale.
- [x] Revoca del consenso: ferma anche promemoria e avvisi.
