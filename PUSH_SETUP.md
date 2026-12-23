# Promemoria ad app chiusa

Il database decide ogni minuto cosa inviare, l'app su Cloudflare lo cifra e lo consegna al telefono.
Nessun servizio a pagamento e nessun account Google o Apple.

## 1. Chiavi (una volta sola)
```bash
node scripts/generate-push-keys.mjs
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put VAPID_SUBJECT          # mailto:tuo-indirizzo@tuodominio.it
npx wrangler secret put PUSH_DISPATCH_SECRET
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY   # se non già fatto per Stripe
```
Cambiare le chiavi VAPID in seguito scollega tutti i dispositivi.

## 2. Collegare il database
Dopo `npx supabase db push`, nel SQL editor di Supabase:

```sql
SELECT vault.create_secret('https://app.tuodominio.it/api/push/dispatch', 'push_dispatch_url');
SELECT vault.create_secret('LO_STESSO_PUSH_DISPATCH_SECRET', 'push_dispatch_secret');
```

## 3. Prova
1. Impostazioni > Notifiche > attiva, poi "Invia una prova".
2. Crea una terapia tra 3 minuti, **chiudi l'app**, blocca il telefono e aspetta.
3. Se non arriva: `SELECT * FROM net._http_response ORDER BY id DESC LIMIT 5;` deve mostrare `200`.
   `401` = segreto diverso; `500` = manca una chiave su Cloudflare.

## Limiti da conoscere
- **iPhone**: servono iOS 16.4 o successivo e l'app aggiunta alla schermata Home.
- Suono e insistenza li decide il telefono (silenzioso, Non disturbare, risparmio energetico). Non è una
  sveglia garantita: è scritto anche nei Termini.
- Il testo è generico; il nome del farmaco compare solo se l'utente lo sceglie.
- Consumi: circa 44.000 chiamate al mese con promemoria in ogni minuto, contro le 100.000 **al giorno** del
  piano gratuito di Cloudflare. Su Supabase non si usano Edge Function.
- Lo stesso canale spedisce ogni ora gli avvisi di rinnovo degli abbonamenti annuali: senza questa
  configurazione non partono, e la legge li richiede.
