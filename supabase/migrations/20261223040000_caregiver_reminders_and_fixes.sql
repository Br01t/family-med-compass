-- ============================================================================
-- 1. Promemoria all'ora della dose anche ai caregiver, scelto da ciascuno per ogni paziente.
-- 2. Conferme affidabili: chi ha confermato lo scrive il server; una dose presa non si riapre.
-- 3. Scorte modificate in modo atomico (due persone insieme non si sovrascrivono).
-- 4. Ruoli: il "principale" nominato può davvero gestire; chi ha creato il paziente non può
--    essere escluso; nessun caregiver può eliminare i dati di chi ha un proprio account.
-- 5. Revoca del consenso ai dati sanitari: si fermano anche gli avvisi.
-- 6. Stato del sistema per il controllo automatico (/api/health).
-- ============================================================================

-- ---------------------------------------------------------------- 1. promemoria ai caregiver
CREATE TABLE IF NOT EXISTS public.dose_reminder_prefs (
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  patient_id text NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, patient_id)
);
CREATE INDEX IF NOT EXISTS dose_reminder_prefs_patient_idx ON public.dose_reminder_prefs(patient_id);
ALTER TABLE public.dose_reminder_prefs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dose_reminder_prefs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.dose_reminder_prefs TO authenticated;
GRANT ALL ON public.dose_reminder_prefs TO service_role;
DROP POLICY IF EXISTS "dose_reminder_prefs: own" ON public.dose_reminder_prefs;
CREATE POLICY "dose_reminder_prefs: own" ON public.dose_reminder_prefs FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()) AND public.can_read_patient(patient_id));
DROP POLICY IF EXISTS "mfa: secondo passaggio" ON public.dose_reminder_prefs;
CREATE POLICY "mfa: secondo passaggio" ON public.dose_reminder_prefs AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.mfa_satisfied())) WITH CHECK ((SELECT public.mfa_satisfied()));

-- "care_due": è ora. "care_post": non ancora confermata. Tipi diversi da quelli del paziente:
-- non fanno partire la sveglia a tutto schermo.
CREATE OR REPLACE FUNCTION public.queue_caregiver_dose_reminders()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  INSERT INTO public.notifications
    (target_user_id, kind, severity, title, message, patient_id, therapy_id, event_id, dose_key)
  SELECT r.user_id, k.kind, 'warning',
         left(CASE k.kind WHEN 'care_due' THEN 'È ora: ' ELSE 'Non ancora confermata: ' END
              || t.name || ' per ' || p.name, 200),
         'Dose delle ' || to_char(e.scheduled_at AT TIME ZONE 'Europe/Rome', 'HH24:MI')
           || COALESCE(': ' || NULLIF(t.dosage, ''), '') || '. Conferma da «Dosi da confermare».',
         p.id, t.id, e.id, e.id || ':' || k.kind
  FROM public.events e
  JOIN public.therapies t ON t.id = e.therapy_id
  JOIN public.patients p ON p.id = e.patient_id
  JOIN public.dose_reminder_prefs r ON r.patient_id = p.id
  CROSS JOIN LATERAL (
    SELECT 'care_due' AS kind WHERE e.scheduled_at BETWEEN now() - interval '5 minutes' AND now() + interval '30 seconds'
    UNION ALL
    SELECT 'care_post' WHERE now() >= e.scheduled_at
      + make_interval(mins => LEAST(25, GREATEST(1, COALESCE(t.post_reminder_minutes, 5))))
  ) k
  WHERE e.status = 'scheduled'
    AND e.scheduled_at BETWEEN now() - interval '30 minutes' AND now() + interval '30 seconds'
    AND p.suspended_at IS NULL AND t.suspended_at IS NULL AND t.active AND NOT COALESCE(t.suspended, false)
    AND r.user_id IS DISTINCT FROM p.user_id
    -- chi ha lasciato il gruppo o è stato rimosso non riceve più nulla
    AND (p.owner_user_id = r.user_id OR EXISTS (
      SELECT 1 FROM public.caregiver_patients cp
      WHERE cp.patient_id = p.id AND cp.caregiver_id = r.user_id AND cp.suspended_at IS NULL))
  ON CONFLICT DO NOTHING;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Promemoria ai caregiver non creati: %', SQLERRM; -- non deve fermare gli altri
END $$;

CREATE OR REPLACE FUNCTION public.trg_queue_push()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.kind IN ('reminder_pre', 'due', 'reminder_post', 'final_due', 'missed', 'skipped', 'low_stock',
                  'care_due', 'care_post')
     AND EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = NEW.target_user_id) THEN
    INSERT INTO public.push_outbox (user_id, notification_id) VALUES (NEW.target_user_id, NEW.id);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Push non accodata: %', SQLERRM; -- la notifica nell'app non deve mai saltare
  RETURN NULL;
END $$;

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
        n.kind IN ('reminder_pre', 'due', 'reminder_post', 'final_due', 'care_due', 'care_post')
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

-- ---------------------------------------------------------------- 2. conferme affidabili
CREATE OR REPLACE FUNCTION public.guard_event_write()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.therapy_id IS DISTINCT FROM OLD.therapy_id
       OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
       OR NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at THEN
      RAISE EXCEPTION 'Terapia, paziente e orario di una dose non sono modificabili' USING ERRCODE = '42501';
    END IF;
    -- Già confermata (magari da un altro familiare, un attimo prima): resta la prima conferma.
    IF OLD.status = 'taken' THEN RETURN NULL; END IF;
  END IF;
  IF NEW.status = 'taken' THEN
    -- Chi conferma lo decide il server: nessuno può firmare al posto di un altro.
    NEW.confirmed_by := CASE
      WHEN EXISTS (SELECT 1 FROM public.patients WHERE id = NEW.patient_id AND user_id = auth.uid())
      THEN NEW.patient_id ELSE auth.uid()::text END;
    NEW.confirmed_at := now();
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a_guard_event_write ON public.events;
CREATE TRIGGER a_guard_event_write BEFORE INSERT OR UPDATE ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.guard_event_write();

-- Avviso di scorta bassa: una volta al giorno per terapia, a tutto il gruppo.
CREATE OR REPLACE FUNCTION public.notify_low_stock(_therapy_id text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  INSERT INTO public.notifications
    (target_user_id, kind, severity, title, message, patient_id, therapy_id, dose_key)
  SELECT cp.caregiver_id, 'low_stock', 'warning', left('Scorta bassa: ' || t.name, 200),
         'Restano ' || t.pills_remaining || ' unità per ' || p.name || '. Programma il riordino.',
         p.id, t.id, t.id || '@lowstock@' || to_char(now() AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD')
  FROM public.therapies t JOIN public.patients p ON p.id = t.patient_id
  JOIN public.caregiver_patients cp ON cp.patient_id = p.id AND cp.suspended_at IS NULL
  WHERE t.id = _therapy_id AND t.pills_remaining <= COALESCE(t.low_stock_threshold, 10)
  ON CONFLICT DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION public.handle_dose_taken()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_therapy public.therapies%rowtype;
  v_patient public.patients%rowtype;
  v_after_snooze boolean;
  v_kind text; v_by text; v_taken_at timestamptz; v_delta int; v_before int; v_after int;
BEGIN
  IF NEW.status <> 'taken' OR (TG_OP = 'UPDATE' AND OLD.status = 'taken') THEN RETURN NEW; END IF;
  SELECT * INTO v_therapy FROM public.therapies WHERE id = NEW.therapy_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO v_patient FROM public.patients WHERE id = NEW.patient_id;

  v_after_snooze := TG_OP = 'UPDATE' AND OLD.status = 'snoozed';
  v_kind := CASE WHEN v_after_snooze THEN 'taken_after_snooze' ELSE 'taken' END;
  v_taken_at := COALESCE(NEW.confirmed_at, now());

  v_before := COALESCE(v_therapy.pills_remaining, 0);
  v_after := greatest(0, v_before - COALESCE(v_therapy.quantity, 1));
  v_delta := v_after - v_before;
  UPDATE public.therapies SET pills_remaining = v_after WHERE id = NEW.therapy_id;
  IF v_delta <> 0 THEN
    INSERT INTO public.stock_movements (therapy_id, delta, reason, event_id)
      VALUES (NEW.therapy_id, v_delta, 'intake', NEW.id);
  END IF;

  -- Se ha confermato un familiare lo si dice: evita di dare la dose due volte.
  SELECT c.name INTO v_by FROM public.caregivers c WHERE c.id::text = NEW.confirmed_by;
  INSERT INTO public.notifications
    (target_user_id, kind, severity, title, message, patient_id, therapy_id, event_id, dose_key, created_at)
  SELECT cp.caregiver_id, v_kind, 'info',
         left(CASE WHEN v_by IS NULL THEN v_patient.name || ' ha confermato ' || v_therapy.name
                   ELSE v_by || ' ha confermato ' || v_therapy.name || ' per ' || v_patient.name END
              || CASE WHEN v_after_snooze THEN ' (dopo rimando)' ELSE '' END, 200),
         'Dose delle ' || to_char(NEW.scheduled_at AT TIME ZONE 'Europe/Rome', 'HH24:MI')
           || ', confermata alle ' || to_char(v_taken_at AT TIME ZONE 'Europe/Rome', 'HH24:MI') || '.',
         NEW.patient_id, NEW.therapy_id, NEW.id,
         NEW.therapy_id || '@' || NEW.scheduled_at::text || '@' || v_kind || '@cg@' || cp.caregiver_id, v_taken_at
  FROM public.caregiver_patients cp
  WHERE cp.patient_id = NEW.patient_id AND cp.suspended_at IS NULL
    AND cp.caregiver_id::text IS DISTINCT FROM NEW.confirmed_by
  ON CONFLICT DO NOTHING;

  PERFORM public.notify_low_stock(NEW.therapy_id);
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.handle_dose_status_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_therapy public.therapies%rowtype;
  v_patient public.patients%rowtype;
  v_old text := CASE WHEN TG_OP = 'UPDATE' THEN COALESCE(OLD.status, '') ELSE '' END;
  v_sev text := 'alert';
  v_at timestamptz := now();
  v_cg_title text; v_cg_msg text; v_pt_title text; v_pt_msg text; v_hhmm text; v_min int;
BEGIN
  IF NEW.status = 'snoozed' AND TG_OP = 'UPDATE' AND (v_old = 'snoozed' OR OLD.snoozed_until IS NOT NULL) THEN
    RAISE EXCEPTION 'Questa dose è già stata rimandata una volta e non può essere rimandata di nuovo.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = v_old OR NEW.status NOT IN ('snoozed', 'skipped', 'missed') THEN RETURN NEW; END IF;

  SELECT * INTO v_therapy FROM public.therapies WHERE id = NEW.therapy_id;
  SELECT * INTO v_patient FROM public.patients WHERE id = NEW.patient_id;
  v_hhmm := to_char(NEW.scheduled_at AT TIME ZONE 'Europe/Rome', 'HH24:MI');

  IF NEW.status = 'snoozed' THEN
    v_sev := 'warning';
    v_min := GREATEST(1, round(extract(epoch FROM COALESCE(NEW.snoozed_until, now()) - now()) / 60)::int);
    v_cg_title := v_patient.name || ' ha rimandato ' || v_therapy.name;
    v_cg_msg := 'Dose delle ' || v_hhmm || ', rimandata di ' || v_min || ' min (unico rimando consentito).';
    v_pt_title := 'Hai rimandato ' || v_therapy.name;
    v_pt_msg := 'Dose delle ' || v_hhmm || ' rimandata di ' || v_min || ' min. Non potrai rimandarla ancora.';
  ELSIF NEW.status = 'skipped' THEN
    v_cg_title := 'Dose saltata: ' || v_therapy.name || ' per ' || v_patient.name;
    v_cg_msg := 'La dose delle ' || v_hhmm || ' è stata segnata come saltata.';
    v_pt_title := 'Hai saltato ' || v_therapy.name;
    v_pt_msg := 'La dose delle ' || v_hhmm || ' è stata segnata come saltata. Un familiare potrebbe scriverti per sapere come stai.';
  ELSE
    -- ora in cui è davvero diventata "dimenticata", non quella del controllo
    v_at := LEAST(now(), NEW.scheduled_at
      + make_interval(mins => LEAST(1440, GREATEST(30, COALESCE(v_therapy.timeout_minutes, 180)))));
    v_cg_title := 'Dose non confermata: ' || v_therapy.name || ' per ' || v_patient.name;
    v_cg_msg := 'Nessuno ha confermato la dose delle ' || v_hhmm || ' entro il tempo massimo.';
    v_pt_title := 'Dose non confermata: ' || v_therapy.name;
    v_pt_msg := 'La dose delle ' || v_hhmm || ' non risulta confermata. Un familiare potrebbe scriverti per sapere come stai.';
  END IF;

  INSERT INTO public.notifications
    (target_user_id, kind, severity, title, message, patient_id, therapy_id, event_id, dose_key, created_at)
  SELECT cp.caregiver_id, NEW.status, v_sev, left(v_cg_title, 200), v_cg_msg, NEW.patient_id, NEW.therapy_id, NEW.id,
         NEW.therapy_id || '@' || NEW.scheduled_at::text || '@' || NEW.status || '@cg@' || cp.caregiver_id, v_at
  FROM public.caregiver_patients cp WHERE cp.patient_id = NEW.patient_id AND cp.suspended_at IS NULL
  UNION ALL
  SELECT v_patient.user_id, NEW.status, v_sev, left(v_pt_title, 200), v_pt_msg, NEW.patient_id, NEW.therapy_id, NEW.id,
         NEW.therapy_id || '@' || NEW.scheduled_at::text || '@' || NEW.status || '@patient', v_at
  WHERE v_patient.user_id IS NOT NULL
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- 3. scorte
-- _packs: confezioni aggiunte. _units: unità da togliere (rotte, scadute, perse).
CREATE OR REPLACE FUNCTION public.change_therapy_stock(
  _therapy_id text, _packs integer DEFAULT 0, _remove_units integer DEFAULT 0, _reason text DEFAULT 'manual_loss')
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE t public.therapies%rowtype; v_after int;
BEGIN
  IF _packs NOT BETWEEN 0 AND 50 OR _remove_units NOT BETWEEN 0 AND 10000 OR (_packs = 0) = (_remove_units = 0) THEN
    RAISE EXCEPTION 'Quantità non valida' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO t FROM public.therapies WHERE id = _therapy_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_primary_of(t.patient_id) OR public.patient_is_suspended(t.patient_id)
     OR t.suspended_at IS NOT NULL THEN
    RAISE EXCEPTION 'Solo il caregiver principale può modificare le scorte' USING ERRCODE = '42501';
  END IF;
  v_after := GREATEST(0, COALESCE(t.pills_remaining, 0) + _packs * COALESCE(t.pills_per_pack, 0) - _remove_units);
  UPDATE public.therapies SET pills_remaining = v_after, packs = COALESCE(packs, 0) + _packs WHERE id = _therapy_id;
  IF v_after <> COALESCE(t.pills_remaining, 0) THEN
    INSERT INTO public.stock_movements (therapy_id, delta, reason)
    VALUES (_therapy_id, v_after - COALESCE(t.pills_remaining, 0),
            CASE WHEN _packs > 0 THEN 'restock' ELSE 'manual:' || left(COALESCE(_reason, 'manual_loss'), 30) END);
  END IF;
  IF _remove_units > 0 THEN PERFORM public.notify_low_stock(_therapy_id); END IF;
  RETURN v_after;
END $$;

-- ---------------------------------------------------------------- 4. ruoli
-- Principale: chi ha creato il paziente, oppure chi è stato nominato e fa ancora parte del gruppo.
CREATE OR REPLACE FUNCTION public.is_primary_of(_patient_id text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.patients p
    WHERE p.id = _patient_id AND (
      p.owner_user_id = public.session_uid()
      OR (p.primary_caregiver_id = public.session_uid() AND (p.owner_user_id IS NULL OR EXISTS (
            SELECT 1 FROM public.caregiver_patients cp
            WHERE cp.patient_id = p.id AND cp.caregiver_id = p.primary_caregiver_id AND cp.suspended_at IS NULL)))
    ));
$$;

-- Eliminare un paziente: solo chi l'ha creato o la persona stessa.
DROP POLICY IF EXISTS "patients: primary or self delete" ON public.patients;
DROP POLICY IF EXISTS "patients: owner or self delete" ON public.patients;
CREATE POLICY "patients: owner or self delete" ON public.patients FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()) OR owner_user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "cp: primary can remove secondary" ON public.caregiver_patients;
CREATE POLICY "cp: primary can remove secondary" ON public.caregiver_patients FOR DELETE TO authenticated
  USING (public.is_primary_of(patient_id) AND caregiver_id <> (SELECT auth.uid())
         AND NOT EXISTS (SELECT 1 FROM public.patients p
                         WHERE p.id = patient_id AND p.owner_user_id = caregiver_id));

CREATE OR REPLACE FUNCTION public.guard_patient_primary()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND OLD.owner_user_id IS NOT NULL
     AND OLD.owner_user_id <> auth.uid() AND OLD.user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Solo chi ha creato il paziente può nominare il caregiver principale' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a_guard_patient_primary ON public.patients;
CREATE TRIGGER a_guard_patient_primary BEFORE UPDATE OF primary_caregiver_id ON public.patients
  FOR EACH ROW WHEN (OLD.primary_caregiver_id IS DISTINCT FROM NEW.primary_caregiver_id)
  EXECUTE FUNCTION public.guard_patient_primary();

-- Azzerare lo storico è irreversibile: resta a chi ha la titolarità, non al nominato.
DO $$
DECLARE v_def text := pg_get_functiondef('public.reset_patient_history(text)'::regprocedure);
BEGIN
  EXECUTE replace(v_def, 'NOT public.is_primary_of(_patient_id)', 'NOT public.owns_patient(_patient_id)');
END $$;

-- Anche il principale nominato può invitare.
DO $$
DECLARE v_def text := pg_get_functiondef('public.create_family_invite(text,integer,integer)'::regprocedure);
BEGIN
  IF position('is_primary_of' IN v_def) = 0 THEN
    EXECUTE replace(v_def, 'p.user_id = public.session_uid()', 'p.user_id = public.session_uid() or public.is_primary_of(p.id)');
  END IF;
END $$;

-- ---------------------------------------------------------------- 5. revoca del consenso
CREATE OR REPLACE FUNCTION public.trg_notification_consent()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.user_consents WHERE user_id = NEW.target_user_id AND kind = 'health_data')
     AND NOT EXISTS (SELECT 1 FROM public.user_consents
                     WHERE user_id = NEW.target_user_id AND kind = 'health_data' AND granted AND revoked_at IS NULL) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a_notification_consent ON public.notifications;
CREATE TRIGGER a_notification_consent BEFORE INSERT ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.trg_notification_consent();
CREATE INDEX IF NOT EXISTS user_consents_user_kind_idx ON public.user_consents(user_id, kind);

-- ---------------------------------------------------------------- 6. stato del sistema
-- Nessun dato personale: solo se i promemoria girano e se gli invii si accumulano.
CREATE OR REPLACE FUNCTION public.system_health()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_last timestamptz;
BEGIN
  SELECT max(d.end_time) INTO v_last
  FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid
  WHERE j.jobname = 'familymed-dose-scheduler' AND d.status = 'succeeded' AND d.start_time > now() - interval '1 hour';
  RETURN jsonb_build_object(
    'scheduler', COALESCE(v_last > now() - interval '10 minutes', false),
    'push', NOT EXISTS (SELECT 1 FROM public.push_outbox WHERE created_at < now() - interval '10 minutes'));
END $$;

REVOKE EXECUTE ON FUNCTION public.queue_caregiver_dose_reminders(), public.trg_queue_push(), public.push_claim(integer),
  public.guard_event_write(), public.notify_low_stock(text), public.handle_dose_taken(), public.handle_dose_status_change(),
  public.change_therapy_stock(text, integer, integer, text), public.guard_patient_primary(),
  public.trg_notification_consent(), public.system_health() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_therapy_stock(text, integer, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.push_claim(integer), public.system_health() TO service_role;

SELECT cron.schedule('familymed-dose-scheduler', '* * * * *',
  $$ SELECT public.process_dose_schedule(); SELECT public.queue_caregiver_dose_reminders(); SELECT public.push_request_dispatch(); $$);
