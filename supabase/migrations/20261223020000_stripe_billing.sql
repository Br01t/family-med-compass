-- ============================================================================
-- Abbonamenti Stripe e chiusura degli abusi sui piani
--
-- Stripe è l'unica fonte di verità: il server legge lo stato reale da Stripe e lo passa a
-- billing_apply(). Nessuna di queste tabelle è scrivibile dal client.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.billing_customers (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  stripe_customer_id text NOT NULL UNIQUE,
  -- true dopo una contestazione della carta: niente nuovi acquisti finché non lo sblocchi tu
  blocked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.billing_subscriptions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  stripe_subscription_id text NOT NULL,
  status text NOT NULL,
  plan text NOT NULL CHECK (plan IN ('pro', 'max')),
  billing_interval text NOT NULL CHECK (billing_interval IN ('month', 'year')),
  started_at timestamptz NOT NULL,
  current_period_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  -- cosa mantenere quando il piano scenderà (scelto dall'utente alla disdetta)
  downgrade_choices jsonb,
  contract_email_sent_at timestamptz,
  -- scadenza per cui è già partito l'avviso di rinnovo annuale
  renewal_notice_for timestamptz,
  synced_at timestamptz NOT NULL
);

-- Ricevute del recesso (art. 54-bis Codice del consumo): restano anche se l'account
-- viene cancellato, senza più riferimento all'utente.
CREATE TABLE IF NOT EXISTS public.billing_withdrawals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  stripe_subscription_id text NOT NULL UNIQUE,
  requested_at timestamptz NOT NULL DEFAULT now(),
  refund_cents integer,
  refunded_at timestamptz,
  receipt text
);
CREATE INDEX IF NOT EXISTS billing_withdrawals_user_idx ON public.billing_withdrawals(user_id);

ALTER TABLE public.billing_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_withdrawals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.billing_customers, public.billing_subscriptions, public.billing_withdrawals
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.billing_customers, public.billing_subscriptions, public.billing_withdrawals TO service_role;
GRANT SELECT (user_id, status, plan, billing_interval, started_at, current_period_end, cancel_at_period_end)
  ON public.billing_subscriptions TO authenticated;
GRANT SELECT (id, user_id, requested_at, refund_cents, refunded_at, receipt)
  ON public.billing_withdrawals TO authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['billing_customers', 'billing_subscriptions', 'billing_withdrawals'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "mfa: secondo passaggio" ON public.%I', t);
    EXECUTE format('CREATE POLICY "mfa: secondo passaggio" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
                    USING ((SELECT public.mfa_satisfied())) WITH CHECK ((SELECT public.mfa_satisfied()))', t);
  END LOOP;
END $$;
DROP POLICY IF EXISTS "billing_subscriptions: read own" ON public.billing_subscriptions;
CREATE POLICY "billing_subscriptions: read own" ON public.billing_subscriptions
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS "billing_withdrawals: read own" ON public.billing_withdrawals;
CREATE POLICY "billing_withdrawals: read own" ON public.billing_withdrawals
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

-- Prove raccolte prima del pagamento: condizioni di vendita e richiesta di attivazione immediata.
ALTER TABLE public.user_consents DROP CONSTRAINT IF EXISTS user_consents_kind_check;
ALTER TABLE public.user_consents ADD CONSTRAINT user_consents_kind_check
  CHECK (kind IN ('terms_privacy', 'health_data', 'caregiver_authorization', 'age_declaration',
                  'sale_terms', 'immediate_start'));

-- ---------------------------------------------------------------------------
-- Limiti e piano del paziente: conta il piano PAGATO da chi è titolare
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.plan_patient_limit(_plan text)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE _plan WHEN 'max' THEN 10 WHEN 'pro' THEN 2 ELSE 1 END;
$$;

-- Prima valeva il piano "effettivo", ereditato anche solo per invito: un unico abbonamento
-- Max dava le funzioni Max ai pazienti di tutte le persone invitate.
-- Il piano del caregiver principale vale solo entro il numero di pazienti del suo piano.
CREATE OR REPLACE FUNCTION public.get_patient_owner_plan(p_patient_id text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE WHEN bool_or(plan = 'max') THEN 'max' WHEN bool_or(plan = 'pro') THEN 'pro' ELSE 'free' END
  FROM (
    SELECT pr.subscription_plan_own AS plan
    FROM public.patients p JOIN public.profiles pr ON pr.id = p.user_id OR pr.id = p.owner_user_id
    WHERE p.id = p_patient_id
    UNION ALL
    SELECT pr.subscription_plan_own
    FROM public.patients p JOIN public.profiles pr ON pr.id = p.primary_caregiver_id
    WHERE p.id = p_patient_id AND p.owner_user_id IS NULL
      AND (SELECT count(*) FROM public.patients o
           WHERE o.suspended_at IS NULL AND o.id <> p.id
             AND (o.owner_user_id = pr.id OR (o.owner_user_id IS NULL AND o.primary_caregiver_id = pr.id))
             AND (o.created_at, o.id) < (p.created_at, p.id)
          ) < public.plan_patient_limit(pr.subscription_plan_own)
  ) plans;
$$;

CREATE OR REPLACE FUNCTION public.patient_plan(_patient_id text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.get_patient_owner_plan(_patient_id);
$$;

-- I tre limiti prendono un lock: due richieste contemporanee non passano entrambe.
CREATE OR REPLACE FUNCTION public.check_patient_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_owner uuid := COALESCE(NEW.user_id, NEW.owner_user_id); v_plan text; v_max int;
BEGIN
  IF v_owner IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('patients:' || v_owner, 0));
  SELECT COALESCE(subscription_plan_own, 'free') INTO v_plan FROM public.profiles WHERE id = v_owner;
  v_plan := COALESCE(v_plan, 'free');
  v_max := public.plan_patient_limit(v_plan);
  IF (SELECT count(*) FROM public.patients
      WHERE COALESCE(user_id, owner_user_id) = v_owner AND suspended_at IS NULL) >= v_max THEN
    RAISE EXCEPTION 'Limite pazienti raggiunto per il piano % (Max: %). Passa a Pro o Max.', v_plan, v_max;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.check_therapy_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT COALESCE(NEW.active, false) OR (TG_OP = 'UPDATE' AND OLD.active = NEW.active) THEN RETURN NEW; END IF;
  IF public.get_patient_owner_plan(NEW.patient_id) IN ('pro', 'max') THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('therapies:' || NEW.patient_id, 0));
  IF (SELECT count(*) FROM public.therapies
      WHERE patient_id = NEW.patient_id AND active AND suspended_at IS NULL AND id <> NEW.id) >= 3 THEN
    RAISE EXCEPTION 'Limite di 3 terapie attive raggiunto per il piano Free. Passa a Pro o Max per terapie illimitate.';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.check_caregiver_invite_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_plan text := public.get_patient_owner_plan(NEW.patient_id); v_max int;
BEGIN
  v_max := CASE v_plan WHEN 'max' THEN 10 WHEN 'pro' THEN 5 ELSE 1 END;
  PERFORM pg_advisory_xact_lock(hashtextextended('caregivers:' || NEW.patient_id, 0));
  IF (SELECT count(*) FROM public.caregiver_patients WHERE patient_id = NEW.patient_id) >= v_max THEN
    RAISE EXCEPTION 'Limite caregiver per questo paziente raggiunto per il piano % (Max % persone). Passa a Pro o Max per collaborare con altre persone.', v_plan, v_max;
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Cambio piano
-- ---------------------------------------------------------------------------

-- Corpo di perform_downgrade() invariato, ma con l'utente come parametro: lo usa anche il
-- server quando l'abbonamento finisce. Non è eseguibile dagli utenti.
CREATE OR REPLACE FUNCTION public.apply_downgrade(_uid uuid, _new_plan text, _keep_patient_ids text[], _keep_therapy_ids jsonb, _keep_caregiver_ids jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_uid                  uuid := _uid;
  v_current_plan         text;
  v_plan_order           int;
  v_new_plan_order       int;
  v_caregiver_extra_limit int;
  v_therapy_limit        int;
  v_suspended_patients   int := 0;
  v_suspended_therapies  int := 0;
  v_suspended_caregivers int := 0;
  v_patient_id           text;
  v_keep_therapy_arr     text[];
  v_keep_caregiver_arr   uuid[];
  v_suspended_patient_ids text[];
  v_patient_limit        int;
  v_kept_active_therapies int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  SELECT COALESCE(subscription_plan_own, 'free') INTO v_current_plan
  FROM public.profiles WHERE id = v_uid;

  v_plan_order     := CASE v_current_plan WHEN 'free' THEN 0 WHEN 'pro' THEN 1 WHEN 'max' THEN 2 ELSE 0 END;
  v_new_plan_order := CASE _new_plan WHEN 'free' THEN 0 WHEN 'pro' THEN 1 WHEN 'max' THEN 2 ELSE 0 END;

  IF v_new_plan_order >= v_plan_order THEN
    RAISE EXCEPTION 'Not a downgrade: % -> %', v_current_plan, _new_plan;
  END IF;

  v_caregiver_extra_limit := CASE _new_plan WHEN 'free' THEN 0 WHEN 'pro' THEN 4 WHEN 'max' THEN 9 ELSE 0 END;
  v_therapy_limit         := CASE _new_plan WHEN 'free' THEN 3 ELSE -1 END;
  v_patient_limit         := CASE _new_plan WHEN 'free' THEN 1 WHEN 'pro' THEN 2 WHEN 'max' THEN 10 ELSE 1 END;

  -- 0. Validazione server-side: il client non può dichiarare di "tenere"
  --    più record di quanti il nuovo piano ne consente.
  IF (SELECT count(*) FROM public.patients
       WHERE owner_user_id = v_uid
         AND suspended_at IS NULL
         AND id = ANY(COALESCE(_keep_patient_ids, ARRAY[]::text[]))) > v_patient_limit THEN
    RAISE EXCEPTION 'Downgrade non valido: il piano % consente al massimo % pazienti', _new_plan, v_patient_limit;
  END IF;

  IF v_therapy_limit >= 0 THEN
    FOR v_patient_id IN
      SELECT id FROM public.patients
      WHERE owner_user_id = v_uid
        AND suspended_at IS NULL
        AND id = ANY(COALESCE(_keep_patient_ids, ARRAY[]::text[]))
    LOOP
      SELECT count(*) INTO v_kept_active_therapies
      FROM public.therapies t
      WHERE t.patient_id = v_patient_id
        AND t.active = true
        AND t.suspended_at IS NULL
        AND t.id IN (
          SELECT jsonb_array_elements_text(COALESCE(_keep_therapy_ids->v_patient_id, '[]'::jsonb))
        );
      IF v_kept_active_therapies > v_therapy_limit THEN
        RAISE EXCEPTION 'Downgrade non valido: il piano % consente al massimo % terapie attive per paziente', _new_plan, v_therapy_limit;
      END IF;
    END LOOP;
  END IF;

  IF v_caregiver_extra_limit > 0 AND _keep_caregiver_ids IS NOT NULL THEN
    FOR v_patient_id IN SELECT jsonb_object_keys(_keep_caregiver_ids) LOOP
      IF jsonb_array_length(_keep_caregiver_ids->v_patient_id) > v_caregiver_extra_limit THEN
        RAISE EXCEPTION 'Downgrade non valido: il piano % consente al massimo % caregiver aggiuntivi per paziente', _new_plan, v_caregiver_extra_limit;
      END IF;
    END LOOP;
  END IF;

  -- 1. Pazienti sospesi: raccogli gli ID prima di aggiornare
  SELECT array_agg(id) INTO v_suspended_patient_ids
  FROM public.patients
  WHERE owner_user_id = v_uid
    AND suspended_at IS NULL
    AND id <> ALL(COALESCE(_keep_patient_ids, ARRAY[]::text[]));

  IF v_suspended_patient_ids IS NOT NULL AND array_length(v_suspended_patient_ids, 1) > 0 THEN
    UPDATE public.patients
    SET suspended_at = now()
    WHERE id = ANY(v_suspended_patient_ids);

    GET DIAGNOSTICS v_suspended_patients = ROW_COUNT;

    -- Cancella subito gli eventi futuri dei pazienti sospesi
    DELETE FROM public.events
    WHERE patient_id = ANY(v_suspended_patient_ids)
      AND status = 'scheduled'
      AND scheduled_at >= now();
  END IF;

  -- 2. Terapie dei pazienti mantenuti
  IF v_therapy_limit >= 0 THEN
    FOR v_patient_id IN
      SELECT id FROM public.patients
      WHERE owner_user_id = v_uid
        AND suspended_at IS NULL
        AND id = ANY(COALESCE(_keep_patient_ids, ARRAY[]::text[]))
    LOOP
      v_keep_therapy_arr := ARRAY(
        SELECT jsonb_array_elements_text(
          COALESCE(_keep_therapy_ids->v_patient_id, '[]'::jsonb)
        )
      );

      -- Sospendi terapie non incluse
      UPDATE public.therapies
      SET suspended_at     = now(),
          suspended_reason = 'downgrade',
          suspended        = true,
          active           = false
      WHERE patient_id    = v_patient_id
        AND suspended_at IS NULL
        AND id <> ALL(v_keep_therapy_arr);

      GET DIAGNOSTICS v_suspended_therapies = ROW_COUNT;

      -- Cancella gli eventi futuri delle terapie sospese
      DELETE FROM public.events
      WHERE therapy_id IN (
        SELECT id FROM public.therapies
        WHERE patient_id = v_patient_id
          AND suspended_reason = 'downgrade'
          AND suspended_at >= (now() - interval '5 seconds')
      )
      AND status = 'scheduled'
      AND scheduled_at >= now();
    END LOOP;
  END IF;

  -- 3. Caregiver sui pazienti mantenuti
  IF v_caregiver_extra_limit = 0 THEN
    -- In Free nessun caregiver extra consentito
    UPDATE public.caregiver_patients cp
    SET suspended_at = now()
    FROM public.patients p
    WHERE cp.patient_id = p.id
      AND p.owner_user_id = v_uid
      AND p.id = ANY(COALESCE(_keep_patient_ids, ARRAY[]::text[]))
      AND cp.caregiver_id <> v_uid
      AND cp.suspended_at IS NULL;

    GET DIAGNOSTICS v_suspended_caregivers = ROW_COUNT;
  ELSE
    -- Passaggio con caregiver extra consentiti (es. Max -> Pro, 4 consentiti)
    FOR v_patient_id IN
      SELECT id FROM public.patients
      WHERE owner_user_id = v_uid
        AND id = ANY(COALESCE(_keep_patient_ids, ARRAY[]::text[]))
    LOOP
      IF _keep_caregiver_ids ? v_patient_id THEN
        v_keep_caregiver_arr := ARRAY(
          SELECT jsonb_array_elements_text(_keep_caregiver_ids->v_patient_id)::uuid
        );

        UPDATE public.caregiver_patients
        SET suspended_at = now()
        WHERE patient_id = v_patient_id
          AND caregiver_id <> v_uid
          AND suspended_at IS NULL
          AND caregiver_id <> ALL(v_keep_caregiver_arr);
      ELSE
        -- Fallback: tieni i v_caregiver_extra_limit più vecchi
        UPDATE public.caregiver_patients
        SET suspended_at = now()
        WHERE patient_id = v_patient_id
          AND caregiver_id <> v_uid
          AND suspended_at IS NULL
          AND caregiver_id NOT IN (
            SELECT caregiver_id
            FROM public.caregiver_patients
            WHERE patient_id = v_patient_id
              AND caregiver_id <> v_uid
              AND suspended_at IS NULL
            ORDER BY created_at ASC
            LIMIT v_caregiver_extra_limit
          );
      END IF;

      v_suspended_caregivers := v_suspended_caregivers + (
        SELECT count(*) FROM public.caregiver_patients
        WHERE patient_id = v_patient_id
          AND suspended_at >= (now() - interval '5 seconds')
      );
    END LOOP;
  END IF;

  -- 4. Aggiorna il piano del profilo (il trigger DB propagherà il piano ai membri)
  UPDATE public.profiles
  SET subscription_plan_own = _new_plan
  WHERE id = v_uid;

  RETURN jsonb_build_object(
    'ok',                   true,
    'new_plan',             _new_plan,
    'suspended_patients',   v_suspended_patients,
    'suspended_therapies',  v_suspended_therapies,
    'suspended_caregivers', v_suspended_caregivers,
    'cleanup_after_days',   30
  );
END;
$$;

-- Il client può scendere di piano da solo SOLO senza un abbonamento in corso: altrimenti
-- perderebbe le funzioni continuando a pagare. La disdetta passa dal server.
CREATE OR REPLACE FUNCTION public.perform_downgrade(
  _new_plan text, _keep_patient_ids text[], _keep_therapy_ids jsonb, _keep_caregiver_ids jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_uid uuid := public.session_uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF _new_plan IS NULL OR _new_plan NOT IN ('free', 'pro', 'max') THEN RAISE EXCEPTION 'Piano non valido'; END IF;
  IF public.billing_is_live(v_uid) THEN
    RAISE EXCEPTION 'C''è un abbonamento attivo: usa la disdetta dalla pagina Abbonamento';
  END IF;
  RETURN public.apply_downgrade(v_uid, _new_plan, _keep_patient_ids, _keep_therapy_ids, _keep_caregiver_ids);
END $$;

-- "past_due" resta attivo: Stripe sta ritentando l'addebito (giorni di tolleranza).
CREATE OR REPLACE FUNCTION public.billing_is_live(_uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.billing_subscriptions
                 WHERE user_id = _uid AND status IN ('active', 'trialing', 'past_due'));
$$;

-- Al ripristino dopo un upgrade si riattiva solo ciò che il NUOVO piano consente.
CREATE OR REPLACE FUNCTION public.trg_cascade_plan_on_own_plan_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_rank jsonb := '{"free":0,"pro":1,"max":2}'; v_people int;
BEGIN
  IF NEW.subscription_plan_own IS NOT DISTINCT FROM OLD.subscription_plan_own THEN RETURN NEW; END IF;
  PERFORM public.sync_effective_plan(NEW.id);

  IF (v_rank->>NEW.subscription_plan_own)::int > (v_rank->>OLD.subscription_plan_own)::int THEN
    UPDATE public.patients SET suspended_at = NULL
    WHERE id IN (
      SELECT id FROM public.patients
      WHERE owner_user_id = NEW.id AND suspended_at IS NOT NULL
      ORDER BY suspended_at DESC, created_at
      LIMIT GREATEST(0, public.plan_patient_limit(NEW.subscription_plan_own)
        - (SELECT count(*) FROM public.patients WHERE COALESCE(user_id, owner_user_id) = NEW.id AND suspended_at IS NULL)));

    UPDATE public.therapies t
    SET suspended_at = NULL, suspended_reason = NULL, suspended = false, active = true
    FROM public.patients p
    WHERE t.patient_id = p.id AND p.owner_user_id = NEW.id AND p.suspended_at IS NULL
      AND t.suspended_reason = 'downgrade';

    v_people := CASE NEW.subscription_plan_own WHEN 'max' THEN 10 WHEN 'pro' THEN 5 ELSE 1 END;
    UPDATE public.caregiver_patients cp SET suspended_at = NULL
    FROM (
      SELECT x.caregiver_id, x.patient_id,
             row_number() OVER (PARTITION BY x.patient_id ORDER BY (x.suspended_at IS NOT NULL), x.created_at) AS n
      FROM public.caregiver_patients x JOIN public.patients p ON p.id = x.patient_id
      WHERE p.owner_user_id = NEW.id AND p.suspended_at IS NULL
    ) k
    WHERE cp.caregiver_id = k.caregiver_id AND cp.patient_id = k.patient_id
      AND cp.suspended_at IS NOT NULL AND k.n <= v_people;
  END IF;

  FOR r IN
    SELECT cp.caregiver_id AS uid FROM public.caregiver_patients cp JOIN public.patients p ON p.id = cp.patient_id
    WHERE COALESCE(p.owner_user_id, p.primary_caregiver_id) = NEW.id AND cp.caregiver_id <> NEW.id
    UNION
    SELECT p.user_id FROM public.patients p
    WHERE COALESCE(p.owner_user_id, p.primary_caregiver_id) = NEW.id AND p.user_id <> NEW.id
  LOOP
    PERFORM public.sync_effective_plan(r.uid);
  END LOOP;
  RETURN NEW;
END $$;

-- Unico punto da cui un pagamento cambia il piano. _synced_at è l'istante in cui il server
-- ha INIZIATO a leggere da Stripe: una lettura più vecchia non sovrascrive una più recente.
-- Restituisce true se va inviata la conferma del contratto.
CREATE OR REPLACE FUNCTION public.billing_apply(
  _user_id uuid, _subscription_id text, _status text, _plan text, _interval text,
  _started_at timestamptz, _period_end timestamptz, _cancel_at_period_end boolean, _synced_at timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_old public.billing_subscriptions; v_current text; v_target text; v_choices jsonb;
  v_rank jsonb := '{"free":0,"pro":1,"max":2}';
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('billing:' || _user_id, 0));
  SELECT subscription_plan_own INTO v_current FROM public.profiles WHERE id = _user_id;
  IF NOT FOUND THEN RETURN false; END IF; -- account già eliminato

  SELECT * INTO v_old FROM public.billing_subscriptions WHERE user_id = _user_id;
  IF v_old.user_id IS NOT NULL AND v_old.synced_at > _synced_at THEN RETURN false; END IF;

  INSERT INTO public.billing_subscriptions AS b
    (user_id, stripe_subscription_id, status, plan, billing_interval, started_at, current_period_end,
     cancel_at_period_end, synced_at)
  VALUES (_user_id, _subscription_id, _status, _plan, _interval, _started_at, _period_end,
          _cancel_at_period_end, _synced_at)
  ON CONFLICT (user_id) DO UPDATE SET
    downgrade_choices = CASE WHEN b.stripe_subscription_id = excluded.stripe_subscription_id THEN b.downgrade_choices END,
    contract_email_sent_at = CASE WHEN b.stripe_subscription_id = excluded.stripe_subscription_id THEN b.contract_email_sent_at END,
    stripe_subscription_id = excluded.stripe_subscription_id, status = excluded.status, plan = excluded.plan,
    billing_interval = excluded.billing_interval, started_at = excluded.started_at,
    current_period_end = excluded.current_period_end, cancel_at_period_end = excluded.cancel_at_period_end,
    synced_at = excluded.synced_at
  RETURNING downgrade_choices INTO v_choices;

  -- Un abbonamento mai diventato attivo (pagamento non riuscito) non tocca il piano attuale.
  IF _status IN ('incomplete', 'incomplete_expired') THEN RETURN false; END IF;

  v_target := CASE WHEN _status IN ('active', 'trialing', 'past_due') THEN _plan ELSE 'free' END;
  IF (v_rank->>v_target)::int > (v_rank->>v_current)::int THEN
    UPDATE public.profiles SET subscription_plan_own = v_target WHERE id = _user_id;
  ELSIF v_target <> v_current THEN
    PERFORM public.billing_downgrade(_user_id, v_target, v_choices);
    UPDATE public.billing_subscriptions SET downgrade_choices = NULL WHERE user_id = _user_id;
  END IF;

  RETURN _status = 'active' AND NOT EXISTS (
    SELECT 1 FROM public.billing_subscriptions WHERE user_id = _user_id AND contract_email_sent_at IS NOT NULL);
END $$;

-- Applica le scelte dell'utente se ancora valide, altrimenti tiene i dati più vecchi.
-- Nulla viene cancellato qui: ciò che eccede resta sospeso per 30 giorni.
CREATE OR REPLACE FUNCTION public.billing_downgrade(_uid uuid, _plan text, _choices jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_patients text[]; v_therapies jsonb;
BEGIN
  IF jsonb_typeof(_choices->'patients') = 'array' THEN
    BEGIN
      SELECT array_agg(x) INTO v_patients FROM jsonb_array_elements_text(_choices->'patients') x
      WHERE EXISTS (SELECT 1 FROM public.patients p WHERE p.id = x AND p.owner_user_id = _uid AND p.suspended_at IS NULL);
      IF v_patients IS NOT NULL THEN
        PERFORM public.apply_downgrade(_uid, _plan, v_patients,
          COALESCE(_choices->'therapies', '{}'), COALESCE(_choices->'caregivers', '{}'));
        RETURN;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Scelte di downgrade non applicabili per %: %', _uid, SQLERRM;
    END;
  END IF;

  SELECT array_agg(id) INTO v_patients FROM (
    SELECT id FROM public.patients WHERE owner_user_id = _uid AND suspended_at IS NULL
    ORDER BY created_at, id LIMIT public.plan_patient_limit(_plan)) k;
  -- le 3 terapie attive più vecchie, più tutte quelle già ferme (non contano nel limite)
  SELECT jsonb_object_agg(patient_id, ids) INTO v_therapies FROM (
    SELECT patient_id, jsonb_agg(id) AS ids FROM (
      SELECT id, patient_id, active,
             row_number() OVER (PARTITION BY patient_id, active ORDER BY created_at, id) AS n
      FROM public.therapies WHERE patient_id = ANY(v_patients) AND suspended_at IS NULL) t
    WHERE NOT COALESCE(active, false) OR n <= 3
    GROUP BY patient_id) g;
  PERFORM public.apply_downgrade(_uid, _plan, COALESCE(v_patients, '{}'), COALESCE(v_therapies, '{}'), '{}');
END $$;

-- Non si elimina un account che sta ancora pagando: l'app prima chiude l'abbonamento.
CREATE OR REPLACE FUNCTION public.guard_paying_account_deletion()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF public.billing_is_live(OLD.id) THEN
    RAISE EXCEPTION 'Prima di eliminare l''account va chiuso l''abbonamento' USING ERRCODE = '55000';
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS a_guard_paying_account ON auth.users;
CREATE TRIGGER a_guard_paying_account BEFORE DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.guard_paying_account_deletion();

REVOKE EXECUTE ON FUNCTION
  public.plan_patient_limit(text), public.billing_is_live(uuid),
  public.apply_downgrade(uuid, text, text[], jsonb, jsonb), public.billing_downgrade(uuid, text, jsonb),
  public.billing_apply(uuid, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz),
  public.guard_paying_account_deletion()
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.billing_apply(uuid, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz)
TO service_role;

-- Abbonamenti annuali da avvisare per iscritto prima del rinnovo (art. 65-bis Codice del consumo).
CREATE OR REPLACE FUNCTION public.billing_due_renewal_notices()
RETURNS TABLE(user_id uuid, email text, plan text, period_end timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT b.user_id, u.email::text, b.plan, b.current_period_end
  FROM public.billing_subscriptions b JOIN auth.users u ON u.id = b.user_id
  WHERE b.billing_interval = 'year' AND NOT b.cancel_at_period_end AND public.billing_is_live(b.user_id)
    AND b.current_period_end > now() AND b.current_period_end < now() + interval '40 days'
    AND b.renewal_notice_for IS DISTINCT FROM b.current_period_end
  ORDER BY b.current_period_end LIMIT 20
$$;
REVOKE EXECUTE ON FUNCTION public.billing_due_renewal_notices() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.billing_due_renewal_notices() TO service_role;

-- Le ricevute di recesso si tengono 10 anni (Informativa privacy, sezione 8).
SELECT cron.schedule('familymed-withdrawals-retention', '17 3 1 * *',
  $$ DELETE FROM public.billing_withdrawals WHERE requested_at < now() - interval '10 years' $$);
