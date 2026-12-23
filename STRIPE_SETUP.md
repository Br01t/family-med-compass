# Collegare Stripe

Il codice è pronto. Finché non fai questi passaggi l'app mostra "Pagamenti in arrivo" e non vende nulla.
Fai tutto prima in **modalità test**, poi ripeti con le chiavi vere.

## 1. Account
1. Crea l'account su stripe.com e attiva la verifica in due passaggi.
2. Compila i dati dell'attività, il conto bancario e il testo che comparirà sull'estratto conto (es. `FAMILYMED`):
   un nome riconoscibile evita contestazioni.

## 2. Prodotti, prezzi, portale e webhook
Un solo comando crea tutto, leggendo i prezzi da `src/lib/subscription.ts`:

```bash
STRIPE_SECRET_KEY=sk_test_... APP_URL=https://app.tuodominio.it node scripts/stripe-setup.mjs
```

Alla fine stampa `STRIPE_WEBHOOK_SECRET=whsec_...`: salvalo subito. Se cambi un prezzo, rilancia il comando:
chi è già abbonato tiene il vecchio prezzo, chi compra dopo paga il nuovo. Se il prezzo su Stripe è diverso
da quello mostrato nell'app, l'app rifiuta di vendere.

## 3. Segreti su Cloudflare
```bash
npx wrangler secret put APP_URL                     # https://app.tuodominio.it
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY   # Supabase > Project Settings > API
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler secret put RESEND_API_KEY              # conferma contratto, avviso rinnovo, ricevuta recesso
npx wrangler secret put EMAIL_FROM                  # FamilyMed <no-reply@tuodominio.it>
```
Mai con prefisso `VITE_`: finirebbero nel codice pubblico. Per la chiave Stripe conviene una **chiave limitata**
(Developers > API keys > Create restricted key) con scrittura solo su: Customers, Checkout Sessions,
Customer portal, Subscriptions, Refunds e lettura su: Prices, Invoices, Charges, PaymentIntents, Disputes.
Lo script del punto 2 va invece lanciato con la chiave segreta normale.

## 4. Impostazioni da controllare nella Dashboard Stripe
- **Billing > Revenue recovery**: ritenta i pagamenti (Smart Retries) e, se falliscono tutti, **Cancel the subscription**.
- **Billing > Automatic / Customer emails**: attiva le email per pagamento fallito e carta in scadenza.
- **Radar**: lascia attive le regole predefinite; blocca se il CVC non corrisponde.
- **Tax / fatture**: decidi con il commercialista. I prezzi sono già "IVA inclusa".

## 5. Prova in modalità test
| Cosa | Come | Risultato atteso |
|---|---|---|
| Acquisto | carta `4242 4242 4242 4242` | piano attivo in pochi secondi, email di conferma |
| 3D Secure | carta `4000 0025 0000 3155` | chiede conferma, poi attiva |
| Carta rifiutata | carta `4000 0000 0000 9995` | nessun piano |
| Cambio Pro -> Max e ritorno | pagina Abbonamento | importo mostrato da Stripe prima di confermare |
| Disdetta e ripensamento | pagina Abbonamento | piano attivo fino a scadenza |
| Recesso | "Recedi dal contratto qui" | rimborso su Stripe, piano Free, ricevuta |
| Contestazione | carta `4000 0000 0000 0259` | abbonamento chiuso, nuovi acquisti bloccati |
| Eliminazione account | Impostazioni | abbonamento annullato su Stripe |

In locale: `stripe listen --forward-to http://localhost:3000/api/billing/webhook`.
I test automatici (`tests/billing`) usano uno Stripe finto: non sostituiscono questa prova.

## 6. Passare ai pagamenti veri
Ripeti i punti 2 e 3 con le chiavi live. **Con chiavi live l'app non incassa** finché mancano i dati del
venditore in `src/lib/legal-contact.ts` o l'invio email.

## Da sapere
- Il piano cambia solo quando Stripe conferma: né l'app né l'indirizzo di ritorno possono attivarlo.
- **Rimborsi da fare a mano**: chi cancella l'account con il pagamento ancora aperto e poi paga (nei log:
  "valuta il rimborso"); il credito residuo di chi chiude dopo un passaggio a un piano più basso.
- Sbloccare un cliente dopo una contestazione risolta (SQL editor di Supabase):
  `UPDATE public.billing_customers SET blocked = false WHERE stripe_customer_id = 'cus_...';`
- Le commissioni Stripe non vengono restituite sui rimborsi.
