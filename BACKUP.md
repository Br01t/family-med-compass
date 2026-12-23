# Backup e controllo del servizio

Il piano Free di Supabase non ha backup. Qui c'è una copia notturna **cifrata**, gestita da GitHub Actions e
salvata su Cloudflare R2 (Europa). È spenta finché non la configuri.

## Attivare il backup
1. Sul tuo computer: `brew install age`, poi `age-keygen -o familymed-backup.txt`.
   Il file contiene la **chiave privata**: mettila nel gestore di password e in un secondo posto sicuro, **mai**
   su GitHub. Chi la perde non può più aprire i backup.
2. Cloudflare > R2: crea il bucket `familymed-backup` con **giurisdizione UE**; in Settings aggiungi la regola
   "elimina gli oggetti dopo 30 giorni" (è scritto nell'informativa privacy). Crea un token con accesso solo a
   quel bucket.
3. GitHub > Settings > Secrets and variables > Actions:

| Tipo | Nome | Valore |
|---|---|---|
| Variable | `BACKUP_PUBLIC_KEY` | la riga `age1...` del file |
| Variable | `R2_ENDPOINT` | `https://<account>.eu.r2.cloudflarestorage.com` |
| Variable | `R2_BUCKET` | `familymed-backup` |
| Variable | `SUPABASE_URL` | `https://<ref>.supabase.co` |
| Secret | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | dal token R2 |
| Secret | `SUPABASE_DB_URL` | Supabase > Connect > **Session pooler**, con la password |
| Secret | `SUPABASE_SERVICE_ROLE_KEY` | serve solo per le foto |

4. Il repository deve essere **privato**, con verifica in due passaggi per chi vi accede.
5. Actions > "Backup cifrato" > Run workflow. Deve finire in verde e comparire un file nel bucket.
6. Salva nel gestore di password anche la chiave che cifra le note (non è nel backup, senza non si leggono):
   `SELECT name, decrypted_secret FROM vault.decrypted_secrets;`

## Ripristinare (da provare almeno una volta prima di vendere)
```bash
# progetto Supabase nuovo e vuoto
npx supabase link --project-ref <nuovo-ref> && npx supabase db push
bash scripts/restore.sh familymed_AAAA-MM-GG_HHMM.tar.age familymed-backup.txt "postgresql://..."
```
Lo script si ferma se il database contiene già utenti e alla fine confronta i conteggi. Poi: ricrea i segreti
del Vault, ricarica le foto dalla cartella `foto-da-ricaricare`, aggiorna gli indirizzi su Cloudflare. Gli
account cancellati dopo la data del backup vanno cancellati di nuovo (GDPR).

## Sapere se qualcosa si rompe
Errori, backup falliti e servizio fermo arrivano su un canale Slack: vedi `MESSA_ONLINE.md`, punto 2.
Il controllo ogni 30 minuti (`monitor.yml`) si accende creando su GitHub la variabile `APP_URL`.

GitHub sospende le attività programmate dei repository pubblici dopo 60 giorni senza modifiche: riattivale da Actions.
