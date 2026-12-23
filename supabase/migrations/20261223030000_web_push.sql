-- ============================================================================
-- Promemoria anche ad app chiusa (notifiche push del browser)
--
-- 1. L'utente attiva le notifiche su un dispositivo -> push_subscriptions.
-- 2. Ogni notifica importante finisce in push_outbox (solo se l'utente ha dispositivi).
-- 3. Ogni minuto, subito dopo lo scheduler, se c'è qualcosa da inviare il database chiama
--    l'app su Cloudflare (pg_net), che cifra e consegna i messaggi.
-- Con zero notifiche in coda non parte nessuna chiamata: resta tutto nei piani gratuiti.
--
-- Da configurare una volta (vedi PUSH_SETUP.md): segreti push_dispatch_url e
-- push_dispatch_secret nel Vault. Senza, le notifiche nell'app funzionano come prima.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Solo i servizi push dei browser: il server scrive a questo indirizzo e non deve poter
  -- essere usato per chiamare siti qualsiasi.
  endpoint text NOT NULL UNIQUE CHECK (
    char_length(endpoint) <= 1000 AND endpoint ~
    '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/[!-~]+$'),
  p256dh text NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth text NOT NULL CHECK (auth ~ '^[A-Za-z0-9_-]{22}$'),
  -- Di base la notifica NON nomina il farmaco: si legge anche a schermo bloccato.
  show_details boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON public.push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS public.push_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  notification_id uuid REFERENCES public.notifications(id) ON DELETE CASCADE, -- NULL = prova
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  attempts smallint NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS push_outbox_user_idx ON public.push_outbox(user_id);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_subscriptions, public.push_outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.push_subscriptions, public.push_outbox TO service_role;
GRANT SELECT (id, user_id, endpoint, show_details, created_at, last_success_at), DELETE
  ON public.push_subscriptions TO authenticated;
DROP POLICY IF EXISTS "push_subscriptions: own" ON public.push_subscriptions;
CREATE POLICY "push_subscriptions: own" ON public.push_subscriptions
  FOR ALL TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['push_subscriptions', 'push_outbox'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "mfa: secondo passaggio" ON public.%I', t);
    EXECUTE format('CREATE POLICY "mfa: secondo passaggio" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
                    USING ((SELECT public.mfa_satisfied())) WITH CHECK ((SELECT public.mfa_satisfied()))', t);
  END LOOP;
END $$;

-- Registra o aggiorna questo dispositivo. Se sullo stesso browser accede un'altra persona,
-- il dispositivo passa a lei: chi c'era prima non deve più ricevere lì i propri promemoria.
CREATE OR REPLACE FUNCTION public.save_push_subscription(
  _endpoint text, _p256dh text, _auth text, _show_details boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_uid uuid := public.session_uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Non autenticato' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('push:' || v_uid, 0));
  INSERT INTO public.push_subscriptions AS s (user_id, endpoint, p256dh, auth, show_details)
  VALUES (v_uid, _endpoint, _p256dh, _auth, COALESCE(_show_details, false))
  ON CONFLICT (endpoint) DO UPDATE
    SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, show_details = excluded.show_details
    -- le chiavi le conosce solo quel browser: senza, non si può sottrarre il dispositivo altrui
    WHERE s.user_id = excluded.user_id OR (s.p256dh = excluded.p256dh AND s.auth = excluded.auth);
  IF NOT FOUND THEN RAISE EXCEPTION 'Dispositivo già registrato' USING ERRCODE = '42501'; END IF;
  -- al massimo 10 dispositivi: si scartano i più vecchi
  DELETE FROM public.push_subscriptions WHERE id IN (
    SELECT id FROM public.push_subscriptions WHERE user_id = v_uid
    ORDER BY (endpoint = _endpoint) DESC, created_at DESC OFFSET 10);
END $$;

CREATE OR REPLACE FUNCTION public.request_test_push()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_uid uuid := public.session_uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Non autenticato' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('push:' || v_uid, 0));
  IF NOT EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = v_uid) THEN
    RAISE EXCEPTION 'Nessun dispositivo registrato';
  END IF;
  -- una prova alla volta: finché la precedente è in coda non se ne aggiungono altre
  IF NOT EXISTS (SELECT 1 FROM public.push_outbox WHERE user_id = v_uid AND notification_id IS NULL) THEN
    INSERT INTO public.push_outbox (user_id) VALUES (v_uid);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.trg_queue_push()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.kind IN ('reminder_pre', 'due', 'reminder_post', 'final_due', 'missed', 'skipped', 'low_stock')
     AND EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = NEW.target_user_id) THEN
    INSERT INTO public.push_outbox (user_id, notification_id) VALUES (NEW.target_user_id, NEW.id);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Push non accodata: %', SQLERRM; -- la notifica nell'app non deve mai saltare
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_queue_push ON public.notifications;
CREATE TRIGGER trg_queue_push AFTER INSERT ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.trg_queue_push();

-- Il server prende un blocco di messaggi. Una riga per dispositivo.
CREATE OR REPLACE FUNCTION public.push_claim(_limit integer DEFAULT 20)
RETURNS TABLE (outbox_id bigint, subscription_id uuid, endpoint text, p256dh text, auth text,
               kind text, title text, message text, tag text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  -- Inutili: vecchi di 30 minuti, dose già gestita, notifica già letta, 3 tentativi falliti.
  DELETE FROM public.push_outbox o WHERE o.created_at < now() - interval '30 minutes' OR o.attempts >= 3
    OR EXISTS (
      SELECT 1 FROM public.notifications n LEFT JOIN public.events e ON e.id = n.event_id
      WHERE n.id = o.notification_id AND (n.read OR (
        n.kind IN ('reminder_pre', 'due', 'reminder_post', 'final_due')
        AND (n.event_id IS NULL OR e.status IN ('taken', 'skipped', 'missed')))));

  RETURN QUERY
  WITH batch AS (
    SELECT o.id FROM public.push_outbox o
    WHERE o.claimed_at IS NULL OR o.claimed_at < now() - interval '2 minutes'
    ORDER BY o.id LIMIT LEAST(GREATEST(_limit, 1), 40) FOR UPDATE SKIP LOCKED
  ), taken AS (
    UPDATE public.push_outbox o SET claimed_at = now(), attempts = o.attempts + 1
    FROM batch WHERE o.id = batch.id RETURNING o.id, o.user_id, o.notification_id
  )
  SELECT t.id, s.id, s.endpoint, s.p256dh, s.auth, COALESCE(n.kind, 'test'),
         CASE WHEN s.show_details THEN n.title END, CASE WHEN s.show_details THEN n.message END,
         COALESCE(n.event_id, n.id::text, 'test')
  FROM taken t JOIN public.push_subscriptions s ON s.user_id = t.user_id
  LEFT JOIN public.notifications n ON n.id = t.notification_id
  ORDER BY t.id;
END $$;

-- _done: messaggi consegnati o non recuperabili. _gone: dispositivi che non esistono più.
CREATE OR REPLACE FUNCTION public.push_finish(_done bigint[], _gone uuid[], _ok uuid[])
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  DELETE FROM public.push_outbox WHERE id = ANY(_done);
  DELETE FROM public.push_subscriptions WHERE id = ANY(_gone);
  UPDATE public.push_subscriptions SET last_success_at = now()
    WHERE id = ANY(_ok) AND (last_success_at IS NULL OR last_success_at < now() - interval '1 day');
$$;

-- Chiama l'app: una richiesta ogni 20 messaggi, al massimo 10 al minuto.
CREATE OR REPLACE FUNCTION public.push_request_dispatch()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_waiting int; v_url text; v_secret text;
BEGIN
  SELECT count(*) INTO v_waiting FROM (
    SELECT 1 FROM public.push_outbox WHERE claimed_at IS NULL OR claimed_at < now() - interval '2 minutes' LIMIT 200) q;
  -- una volta l'ora lo stesso endpoint manda anche gli avvisi di rinnovo degli abbonamenti annuali
  IF v_waiting = 0 AND extract(minute FROM now()) = 0
     AND EXISTS (SELECT 1 FROM public.billing_due_renewal_notices()) THEN v_waiting := 1; END IF;
  IF v_waiting = 0 THEN RETURN; END IF;
  SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'push_dispatch_url';
  SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'push_dispatch_secret';
  IF v_url IS NULL OR v_secret IS NULL THEN RETURN; END IF;
  PERFORM net.http_post(url := v_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret),
    timeout_milliseconds := 20000)
  FROM generate_series(1, ceil(v_waiting / 20.0)::int);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Invio push non richiesto: %', SQLERRM; -- non deve mai fermare lo scheduler
END $$;

REVOKE EXECUTE ON FUNCTION public.save_push_subscription(text, text, text, boolean), public.request_test_push(),
  public.trg_queue_push(), public.push_claim(integer), public.push_finish(bigint[], uuid[], uuid[]),
  public.push_request_dispatch() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_push_subscription(text, text, text, boolean), public.request_test_push() TO authenticated;
GRANT EXECUTE ON FUNCTION public.push_claim(integer), public.push_finish(bigint[], uuid[], uuid[]) TO service_role;

-- Stesso job dello scheduler (stesso nome = aggiornato): i promemoria partono nello stesso minuto.
SELECT cron.schedule('familymed-dose-scheduler', '* * * * *',
  $$ SELECT public.process_dose_schedule(); SELECT public.push_request_dispatch(); $$);
