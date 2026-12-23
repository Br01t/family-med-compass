-- ============================================================================
-- Sicurezza degli accessi e affidabilità delle dosi (audit del 23/12/2026)
--
-- Ogni punto è stato riprodotto su un database costruito da queste migrazioni e
-- poi ricontrollato dopo la correzione (tests/security/15_access_and_dose_safety).
--
--  1. caregiver_patients: chiunque poteva spostare il PROPRIO collegamento su un
--     altro paziente (update patient_id) e leggerne diagnosi e terapie; un caregiver
--     rimosso rientrava, uno sospeso si riattivava da solo.
--  2. patients: pazienti illimitati sul piano Free (owner nullo), funzioni Max
--     indicando come user_id quello di un altro utente, sospensione annullabile.
--  3. caregiver sospesi: vedevano ancora scheda clinica, parametri, note, export.
--  4. events: confermare una dose riusciva SOLO al titolare; paziente e caregiver
--     secondari erano respinti. Si poteva inoltre agganciare una dose alla terapia
--     di un'altra famiglia e svuotarne le scorte.
--  5. trigger doppi: ogni dose presa scalava le scorte due volte.
--  6. scheduler: un solo dato malformato fermava i promemoria di TUTTI; i nomi delle
--     notifiche non erano quelli attesi dall'app (la sveglia non suonava); le dosi
--     rimandate e mai confermate non diventavano "mancate"; modificando o fermando
--     una terapia restavano attive le dosi vecchie.
--  7. funzioni interne eseguibili da utenti non autenticati.
--  8. consensi GDPR non registrati quando è attiva la conferma dell'email.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Collegamento caregiver-paziente: dal client si modifica solo la parentela
-- ---------------------------------------------------------------------------
REVOKE UPDATE ON TABLE public.caregiver_patients FROM authenticated, anon;
GRANT UPDATE (relationship) ON TABLE public.caregiver_patients TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Guardia sui campi di proprietà di patients e therapies
--    SECURITY INVOKER: current_user è "authenticated" solo per le scritture dirette
--    del client; funzioni di sistema, cron e service_role non sono toccati.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_patient_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;

  IF TG_OP = 'INSERT' THEN
    IF (NEW.user_id IS NOT NULL AND NEW.user_id <> v_uid)
       OR (NEW.owner_user_id IS NOT NULL AND NEW.owner_user_id <> v_uid)
       OR (NEW.primary_caregiver_id IS NOT NULL AND NEW.primary_caregiver_id <> v_uid) THEN
      RAISE EXCEPTION 'Non puoi creare un paziente a nome di un altro utente' USING ERRCODE = '42501';
    END IF;
    -- Un paziente senza alcun titolare sfuggiva ai limiti del piano.
    IF NEW.user_id IS NULL AND NEW.owner_user_id IS NULL THEN
      NEW.owner_user_id := v_uid;
    END IF;
    NEW.suspended_at := NULL;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
     OR NEW.suspended_at IS DISTINCT FROM OLD.suspended_at
     OR (NEW.user_id IS DISTINCT FROM OLD.user_id
         AND NOT (OLD.user_id IS NULL AND NEW.user_id = v_uid)) THEN
    RAISE EXCEPTION 'Campo del paziente non modificabile' USING ERRCODE = '42501';
  END IF;

  IF NEW.primary_caregiver_id IS DISTINCT FROM OLD.primary_caregiver_id
     AND NEW.primary_caregiver_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.caregiver_patients cp
       WHERE cp.patient_id = NEW.id
         AND cp.caregiver_id = NEW.primary_caregiver_id
         AND cp.suspended_at IS NULL
     ) THEN
    RAISE EXCEPTION 'Il caregiver principale deve far parte del gruppo di cura' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

-- "a_": i trigger BEFORE scattano in ordine alfabetico e questo deve precedere
-- check_patient_limit, che conta i pazienti del titolare impostato qui.
DROP TRIGGER IF EXISTS a_guard_patient_write ON public.patients;
CREATE TRIGGER a_guard_patient_write BEFORE INSERT OR UPDATE ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.guard_patient_write();

CREATE OR REPLACE FUNCTION public.guard_therapy_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
DECLARE v_kind text;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.suspended_at := NULL;
    NEW.suspended_reason := NULL;
  ELSIF NEW.patient_id IS DISTINCT FROM OLD.patient_id
     OR NEW.suspended_at IS DISTINCT FROM OLD.suspended_at
     OR NEW.suspended_reason IS DISTINCT FROM OLD.suspended_reason THEN
    RAISE EXCEPTION 'Campo della terapia non modificabile' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' OR NEW.times IS DISTINCT FROM OLD.times THEN
    IF EXISTS (SELECT 1 FROM unnest(NEW.times) x
               WHERE x IS NULL OR x !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') THEN
      RAISE EXCEPTION 'Orario non valido: usa il formato HH:MM' USING ERRCODE = '22007';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' OR NEW.recurrence IS DISTINCT FROM OLD.recurrence THEN
    v_kind := COALESCE(NEW.recurrence->>'kind', 'daily');
    IF v_kind NOT IN ('daily', 'weekdays', 'weekend', 'every_x_days', 'specific_days')
       OR (v_kind = 'every_x_days' AND COALESCE(NEW.recurrence->>'x', '') !~ '^[1-9][0-9]{0,2}$')
       OR (v_kind = 'specific_days' AND jsonb_typeof(NEW.recurrence->'days') IS DISTINCT FROM 'array') THEN
      RAISE EXCEPTION 'Ricorrenza non valida' USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS a_guard_therapy_write ON public.therapies;
CREATE TRIGGER a_guard_therapy_write BEFORE INSERT OR UPDATE ON public.therapies
  FOR EACH ROW EXECUTE FUNCTION public.guard_therapy_write();

-- ---------------------------------------------------------------------------
-- 3. Un caregiver sospeso non vede più nulla: is_caregiver_of() esclude già i
--    collegamenti e i pazienti sospesi, queste policy non la usavano.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_read_patient(_patient_id text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.is_caregiver_of(_patient_id) OR EXISTS (
    SELECT 1 FROM public.patients p
    WHERE p.id = _patient_id AND (p.user_id = auth.uid() OR p.owner_user_id = auth.uid())
  );
$$;

ALTER POLICY "adherence_monthly: read if linked to patient" ON public.adherence_monthly
  USING (public.can_read_patient(patient_id));
ALTER POLICY "medical_profile: read linked" ON public.patient_medical_profiles
  USING (public.can_read_patient(patient_id));
ALTER POLICY "stock: read se accesso alla terapia" ON public.stock_movements
  USING (EXISTS (SELECT 1 FROM public.therapies t
                 WHERE t.id = stock_movements.therapy_id AND public.can_read_patient(t.patient_id)));
ALTER POLICY "vital_signs: read linked" ON public.vital_signs
  USING (public.get_patient_owner_plan(patient_id) IN ('pro', 'max') AND public.can_read_patient(patient_id));
ALTER POLICY "vital_signs: insert linked" ON public.vital_signs
  WITH CHECK (public.get_patient_owner_plan(patient_id) IN ('pro', 'max') AND public.can_read_patient(patient_id));
-- created_by da solo permetteva a un caregiver rimosso di modificare i dati vecchi.
ALTER POLICY "vital_signs: update linked" ON public.vital_signs
  USING (public.can_read_patient(patient_id) AND (public.owns_patient(patient_id) OR created_by = auth.uid()))
  WITH CHECK (public.can_read_patient(patient_id) AND (public.owns_patient(patient_id) OR created_by = auth.uid()));
ALTER POLICY "vital_signs: delete primary" ON public.vital_signs
  USING (public.is_primary_of(patient_id) OR (created_by = auth.uid() AND public.can_read_patient(patient_id)));
ALTER POLICY "wellness_notes: read linked" ON public.wellness_notes
  USING (public.can_read_patient(patient_id)
         AND (public.get_patient_owner_plan(patient_id) IN ('pro', 'max')
              OR occurred_at >= now() - interval '7 days'));
ALTER POLICY "wellness_notes: insert linked" ON public.wellness_notes
  WITH CHECK (public.can_read_patient(patient_id));
ALTER POLICY "wellness_notes: update author" ON public.wellness_notes
  USING (public.can_read_patient(patient_id) AND (public.owns_patient(patient_id) OR created_by = auth.uid()))
  WITH CHECK (public.can_read_patient(patient_id) AND (public.owns_patient(patient_id) OR created_by = auth.uid()));
ALTER POLICY "wellness_notes: delete author" ON public.wellness_notes
  USING (public.can_read_patient(patient_id) AND (public.owns_patient(patient_id) OR created_by = auth.uid()));
ALTER POLICY "profiles: caregiver can read followed patients" ON public.profiles
  USING (EXISTS (SELECT 1 FROM public.patients p
                 WHERE p.user_id = profiles.id AND public.is_caregiver_of(p.id)));
ALTER POLICY "caregivers: family peers read" ON public.caregivers
  USING (EXISTS (SELECT 1 FROM public.caregiver_patients cp
                 WHERE cp.caregiver_id = caregivers.id AND public.is_caregiver_of(cp.patient_id)));

-- Stesso filtro nelle funzioni che leggevano caregiver_patients senza escludere i
-- sospesi. Si modifica solo la condizione: se il testo atteso non c'è, la migrazione
-- si ferma invece di lasciare il buco aperto.
DO $$
DECLARE r record; v_def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('export_my_data', 'FROM public.caregiver_patients WHERE caregiver_id = v_uid',
                       'FROM public.caregiver_patients WHERE caregiver_id = v_uid AND suspended_at IS NULL'),
    ('handle_dose_taken', 'FROM public.caregiver_patients WHERE patient_id = NEW.patient_id',
                          'FROM public.caregiver_patients WHERE patient_id = NEW.patient_id AND suspended_at IS NULL'),
    ('handle_dose_status_change', 'FROM public.caregiver_patients WHERE patient_id = NEW.patient_id',
                                  'FROM public.caregiver_patients WHERE patient_id = NEW.patient_id AND suspended_at IS NULL'),
    ('can_access_caregiver_avatar', 'AND cp_self.caregiver_id = auth.uid()',
                                    'AND cp_self.caregiver_id = auth.uid() AND cp_self.suspended_at IS NULL'),
    ('get_patient_dose_history', 'cp.patient_id = p.id AND cp.caregiver_id = auth.uid()',
                                 'cp.patient_id = p.id AND cp.caregiver_id = auth.uid() AND cp.suspended_at IS NULL AND p.suspended_at IS NULL')
  ) AS t(fn, old_txt, new_txt) LOOP
    SELECT pg_get_functiondef(p.oid) INTO STRICT v_def
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = r.fn;
    IF position(r.new_txt IN v_def) > 0 THEN CONTINUE; END IF;
    IF position(r.old_txt IN v_def) = 0 THEN
      RAISE EXCEPTION 'Funzione % diversa dal previsto: correggere a mano', r.fn;
    END IF;
    EXECUTE replace(v_def, r.old_txt, r.new_txt);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Dosi: le conferma chiunque sia nel gruppo di cura, solo su terapie coerenti
--    (l'app salva con upsert: Postgres valuta anche la policy di INSERT)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.therapy_belongs_to(_therapy_id text, _patient_id text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT public.can_read_patient(_patient_id) AND EXISTS (
    SELECT 1 FROM public.therapies t WHERE t.id = _therapy_id AND t.patient_id = _patient_id);
$$;

DROP POLICY IF EXISTS "events: insert primary" ON public.events;
DROP POLICY IF EXISTS "events: insert linked" ON public.events;
CREATE POLICY "events: insert linked" ON public.events FOR INSERT TO authenticated
  WITH CHECK (public.therapy_belongs_to(therapy_id, patient_id));

CREATE OR REPLACE FUNCTION public.guard_event_write()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.therapy_id IS DISTINCT FROM OLD.therapy_id
     OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
     OR NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at THEN
    RAISE EXCEPTION 'Terapia, paziente e orario di una dose non sono modificabili' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a_guard_event_write ON public.events;
CREATE TRIGGER a_guard_event_write BEFORE UPDATE ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.guard_event_write();

-- ---------------------------------------------------------------------------
-- 5. Trigger doppi. Le quantità già scalate due volte in passato NON vengono
--    ricalcolate: non è possibile distinguerle dalle correzioni manuali.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_dose_taken ON public.events;             -- restano _ins e _upd
DROP TRIGGER IF EXISTS trg_dose_status_change_ins ON public.events; -- resta quello generale
DROP TRIGGER IF EXISTS trg_dose_status_change_upd ON public.events;

-- ---------------------------------------------------------------------------
-- 6. Scheduler
-- ---------------------------------------------------------------------------

-- Genera le dosi di UNA terapia da p_from alle prossime 24 ore (ora di Roma).
CREATE OR REPLACE FUNCTION public.generate_therapy_doses(p_therapy_id text, p_from timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  t record; v_day date; v_dow int; v_kind text; v_ok boolean; v_time text; v_at timestamptz;
  v_to timestamptz := now() + interval '24 hours';
BEGIN
  SELECT th.* INTO t
  FROM public.therapies th JOIN public.patients p ON p.id = th.patient_id
  WHERE th.id = p_therapy_id AND th.active AND NOT COALESCE(th.suspended, false)
    AND th.suspended_at IS NULL AND p.suspended_at IS NULL
    AND cardinality(th.times) > 0;
  IF NOT FOUND THEN RETURN; END IF;

  v_kind := COALESCE(t.recurrence->>'kind', 'daily');
  FOR v_day IN
    SELECT d::date FROM generate_series((p_from AT TIME ZONE 'Europe/Rome')::date,
                                        (v_to AT TIME ZONE 'Europe/Rome')::date, interval '1 day') d
  LOOP
    CONTINUE WHEN v_day < t.start_date OR (t.end_date IS NOT NULL AND v_day > t.end_date);
    v_dow := extract(dow FROM v_day)::int;
    v_ok := CASE v_kind
      WHEN 'weekdays' THEN v_dow BETWEEN 1 AND 5
      WHEN 'weekend' THEN v_dow IN (0, 6)
      WHEN 'every_x_days' THEN
        (v_day - t.start_date) % GREATEST(1, COALESCE((t.recurrence->>'x')::int, 1)) = 0
      WHEN 'specific_days' THEN COALESCE(t.recurrence->'days', '[]'::jsonb) @> to_jsonb(v_dow)
      ELSE true END;
    CONTINUE WHEN NOT v_ok;

    FOREACH v_time IN ARRAY t.times LOOP
      v_at := (v_day::text || ' ' || v_time)::timestamp AT TIME ZONE 'Europe/Rome';
      CONTINUE WHEN v_at < p_from OR v_at > v_to;
      INSERT INTO public.events (id, therapy_id, patient_id, scheduled_at, status, stage, timeline)
      VALUES ('e_' || t.id || '_' || (floor(extract(epoch FROM v_at) * 1000))::bigint,
              t.id, t.patient_id, v_at, 'scheduled', 'scheduled',
              jsonb_build_array(jsonb_build_object(
                'at', to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'kind', 'scheduled', 'message', 'Dose programmata')))
      ON CONFLICT DO NOTHING;
    END LOOP;
  END LOOP;
END $$;

-- Quando una terapia cambia (orari, giorni, stop, sospensione) le dosi future non
-- ancora gestite si ricalcolano subito: prima un farmaco interrotto continuava a
-- essere richiesto fino a 24 ore, e un orario cambiato risultava "dimenticato".
CREATE OR REPLACE FUNCTION public.trg_therapy_reschedule()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.times, NEW.recurrence, NEW.start_date, NEW.end_date, NEW.active, NEW.suspended, NEW.suspended_at)
       IS NOT DISTINCT FROM
       (OLD.times, OLD.recurrence, OLD.start_date, OLD.end_date, OLD.active, OLD.suspended, OLD.suspended_at) THEN
      RETURN NULL;
    END IF;
    DELETE FROM public.notifications n USING public.events e
      WHERE n.event_id = e.id AND e.therapy_id = NEW.id AND e.status = 'scheduled'
        AND e.scheduled_at > now() AND n.kind IN ('reminder_pre', 'due', 'reminder_post');
    DELETE FROM public.events
      WHERE therapy_id = NEW.id AND status = 'scheduled' AND scheduled_at > now();
  END IF;
  BEGIN
    PERFORM public.generate_therapy_doses(NEW.id, now());
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Dosi non generate per la terapia %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_therapy_reschedule ON public.therapies;
CREATE TRIGGER trg_therapy_reschedule AFTER INSERT OR UPDATE ON public.therapies
  FOR EACH ROW EXECUTE FUNCTION public.trg_therapy_reschedule();

-- Ogni terapia e ogni dose sono isolate: un errore su una non ferma le altre.
CREATE OR REPLACE FUNCTION public.process_dose_schedule()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_now timestamptz := now();
  v_id text; v_ev record; v_hhmm text; v_min int; v_deadline timestamptz;
  v_kind text; v_sev text; v_title text; v_msg text;
BEGIN
  -- 1) Dosi delle prossime 24 ore: ogni 15 minuti, o se non ce ne sono in vista.
  IF extract(minute FROM v_now)::int % 15 = 0 OR NOT EXISTS (
    SELECT 1 FROM public.events
    WHERE status = 'scheduled' AND scheduled_at BETWEEN v_now AND v_now + interval '1 hour'
  ) THEN
    FOR v_id IN SELECT id FROM public.therapies
                WHERE active AND NOT COALESCE(suspended, false) AND suspended_at IS NULL LOOP
      BEGIN
        PERFORM public.generate_therapy_doses(v_id, v_now - interval '15 minutes');
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Dosi non generate per la terapia %: %', v_id, SQLERRM;
      END;
    END LOOP;
  END IF;

  -- 2) Promemoria al paziente. "kind" deve coincidere con NotificationKind nell'app
  --    (src/lib/mock-data.ts): è ciò che fa suonare la sveglia (AlarmRinger).
  FOR v_ev IN
    SELECT e.id, e.therapy_id, e.patient_id, e.scheduled_at, e.status, e.snoozed_until, e.final_due_at,
           t.name, t.dosage, t.reminder_intervals, t.post_reminder_minutes, p.user_id
    FROM public.events e
    JOIN public.therapies t ON t.id = e.therapy_id
    JOIN public.patients p ON p.id = e.patient_id
    WHERE p.user_id IS NOT NULL AND p.suspended_at IS NULL
      AND t.suspended_at IS NULL AND NOT COALESCE(t.suspended, false)
      AND ((e.status = 'scheduled'
            AND e.scheduled_at BETWEEN v_now - interval '30 minutes' AND v_now + interval '2 hours')
        OR (e.status = 'snoozed' AND e.final_due_at IS NULL
            AND e.snoozed_until BETWEEN v_now - interval '10 minutes' AND v_now))
  LOOP
    BEGIN
      v_kind := NULL;
      v_hhmm := to_char(v_ev.scheduled_at AT TIME ZONE 'Europe/Rome', 'HH24:MI');
      IF v_ev.status = 'snoozed' THEN
        UPDATE public.events SET stage = 'final_due', final_due_at = v_now WHERE id = v_ev.id;
        v_kind := 'final_due'; v_sev := 'warning';
        v_title := 'Ultima chiamata: ' || v_ev.name;
        v_msg := 'Conferma la dose delle ' || v_hhmm || '. Non puoi più rimandare.';
      ELSIF v_ev.scheduled_at > v_now + interval '30 seconds' THEN
        v_min := ceil(extract(epoch FROM (v_ev.scheduled_at - v_now)) / 60.0)::int;
        IF v_min <= COALESCE(NULLIF(abs(v_ev.reminder_intervals[1]), 0), 10) THEN
          v_kind := 'reminder_pre'; v_sev := 'info';
          v_title := 'Promemoria: ' || v_ev.name;
          v_msg := 'Tra ' || v_min || CASE WHEN v_min = 1 THEN ' minuto' ELSE ' minuti' END
                   || ' è prevista l''assunzione' || COALESCE(' (' || NULLIF(v_ev.dosage, '') || ')', '');
        END IF;
      ELSIF v_ev.scheduled_at >= v_now - interval '5 minutes' THEN
        v_kind := 'due'; v_sev := 'warning';
        v_title := 'È ora della terapia: ' || v_ev.name;
        v_msg := 'Dose delle ' || v_hhmm || COALESCE(': ' || NULLIF(v_ev.dosage, ''), '');
      END IF;

      IF v_kind IS NOT NULL THEN
        INSERT INTO public.notifications
          (target_user_id, kind, severity, title, message, patient_id, therapy_id, event_id, dose_key)
        VALUES (v_ev.user_id, v_kind, v_sev, v_title, v_msg, v_ev.patient_id, v_ev.therapy_id, v_ev.id,
                v_ev.id || ':' || v_kind)
        ON CONFLICT DO NOTHING;
      END IF;

      IF v_ev.status = 'scheduled'
         AND v_now >= v_ev.scheduled_at
                      + make_interval(mins => LEAST(25, GREATEST(1, COALESCE(v_ev.post_reminder_minutes, 5)))) THEN
        INSERT INTO public.notifications
          (target_user_id, kind, severity, title, message, patient_id, therapy_id, event_id, dose_key)
        VALUES (v_ev.user_id, 'reminder_post', 'warning', 'Non hai ancora confermato ' || v_ev.name,
                'La dose delle ' || v_hhmm || ' non risulta confermata.',
                v_ev.patient_id, v_ev.therapy_id, v_ev.id, v_ev.id || ':reminder_post')
        ON CONFLICT DO NOTHING;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Promemoria non creato per la dose %: %', v_ev.id, SQLERRM;
    END;
  END LOOP;

  -- 3) Dosi mancate: dopo il timeout (minimo 30 minuti), oppure 10 minuti dopo la fine
  --    del rimando. I familiari vengono avvisati da handle_dose_status_change().
  FOR v_ev IN
    SELECT e.id, e.status, e.scheduled_at, e.snoozed_until, t.timeout_minutes
    FROM public.events e
    JOIN public.therapies t ON t.id = e.therapy_id
    JOIN public.patients p ON p.id = e.patient_id
    WHERE p.suspended_at IS NULL AND t.suspended_at IS NULL AND NOT COALESCE(t.suspended, false)
      AND ((e.status = 'scheduled' AND e.scheduled_at < v_now - interval '30 minutes')
        OR (e.status = 'snoozed'
            AND COALESCE(e.snoozed_until, e.scheduled_at) < v_now - interval '10 minutes'))
  LOOP
    BEGIN
      v_deadline := CASE WHEN v_ev.status = 'snoozed'
        THEN COALESCE(v_ev.snoozed_until, v_ev.scheduled_at) + interval '10 minutes'
        ELSE v_ev.scheduled_at
             + make_interval(mins => LEAST(1440, GREATEST(30, COALESCE(v_ev.timeout_minutes, 180)))) END;
      CONTINUE WHEN v_now < v_deadline;
      UPDATE public.events
      SET status = 'missed', stage = 'missed',
          -- la timeline ha un tetto di 5000 caratteri: se è piena la dose va comunque segnata
          timeline = CASE WHEN char_length(COALESCE(timeline, '[]'::jsonb)::text) > 4700 THEN timeline
            ELSE COALESCE(timeline, '[]'::jsonb) || jsonb_build_object(
              'at', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
              'kind', 'missed', 'message', 'Dose non confermata entro il tempo massimo') END
      WHERE id = v_ev.id AND status = v_ev.status;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Dose % non segnata come mancata: %', v_ev.id, SQLERRM;
    END;
  END LOOP;
END $$;

-- Notifiche già salvate con i nomi sbagliati
UPDATE public.notifications SET kind = CASE kind
  WHEN 'dose_reminder_pre' THEN 'reminder_pre'
  WHEN 'dose_reminder_exact' THEN 'due'
  ELSE 'reminder_post' END
WHERE kind IN ('dose_reminder_pre', 'dose_reminder_exact', 'dose_reminder_post');

-- ---------------------------------------------------------------------------
-- 7. Funzioni e viste esposte
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.caregiver_dashboard_stats FROM anon, authenticated;

-- Registro accessi: niente righe false sul paziente di un'altra famiglia.
DO $$
DECLARE v_def text; v_anchor text := 'IF auth.uid() IS NULL OR _patient_id IS NULL THEN RETURN; END IF;';
BEGIN
  SELECT pg_get_functiondef('public.log_patient_view(text)'::regprocedure) INTO v_def;
  IF position('can_read_patient' IN v_def) = 0 THEN
    IF position(v_anchor IN v_def) = 0 THEN RAISE EXCEPTION 'log_patient_view diversa dal previsto'; END IF;
    EXECUTE replace(v_def, v_anchor, v_anchor || E'\n  IF NOT public.can_read_patient(_patient_id) THEN RETURN; END IF;');
  END IF;
  v_anchor := 'IF auth.uid() IS NULL THEN RETURN; END IF;';
  SELECT pg_get_functiondef('public.log_gdpr_event(text,text)'::regprocedure) INTO v_def;
  IF position('can_read_patient' IN v_def) = 0 THEN
    IF position(v_anchor IN v_def) = 0 THEN RAISE EXCEPTION 'log_gdpr_event diversa dal previsto'; END IF;
    EXECUTE replace(v_def, v_anchor, v_anchor ||
      E'\n  IF _patient_id IS NOT NULL AND NOT public.can_read_patient(_patient_id) THEN RETURN; END IF;');
  END IF;
END $$;

-- Inviti: al massimo 7 giorni e 10 utilizzi, qualunque cosa chieda il client.
CREATE OR REPLACE FUNCTION public.clamp_family_invite()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  NEW.expires_at := LEAST(NEW.expires_at, now() + interval '7 days');
  NEW.max_uses := LEAST(NEW.max_uses, 10);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS clamp_family_invite ON public.family_invites;
CREATE TRIGGER clamp_family_invite BEFORE INSERT ON public.family_invites
  FOR EACH ROW EXECUTE FUNCTION public.clamp_family_invite();

-- 8. Consensi registrati dal database insieme all'account: con la conferma email attiva
--    il client non ha ancora una sessione e la riga non veniva mai scritta.
--    Inoltre il CHECK non ammetteva 'age_declaration', che l'app invia insieme agli
--    altri: l'intero inserimento falliva e non restava prova di nessun consenso.
ALTER TABLE public.user_consents DROP CONSTRAINT IF EXISTS user_consents_kind_check;
ALTER TABLE public.user_consents ADD CONSTRAINT user_consents_kind_check
  CHECK (kind IN ('terms_privacy', 'health_data', 'caregiver_authorization', 'age_declaration'));

CREATE OR REPLACE FUNCTION public.record_signup_consents()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF jsonb_typeof(NEW.raw_user_meta_data->'consents') = 'array' THEN
    INSERT INTO public.user_consents (user_id, kind, granted, user_agent)
    SELECT DISTINCT NEW.id, k, true, left(NEW.raw_user_meta_data->>'consent_user_agent', 500)
    FROM jsonb_array_elements_text(NEW.raw_user_meta_data->'consents') k
    WHERE k IN ('terms_privacy', 'health_data', 'age_declaration');
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Non blocca la registrazione: senza consenso l'app lo richiede al primo accesso.
  RAISE WARNING 'Consensi non registrati per %: %', NEW.id, SQLERRM;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS on_auth_user_consents ON auth.users;
CREATE TRIGGER on_auth_user_consents AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.record_signup_consents();

-- Nessuna funzione per chi non ha effettuato l'accesso; agli utenti solo quelle usate
-- dall'app, dalle policy RLS e dai CHECK. Alla fine, così copre anche quelle nuove.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
GRANT EXECUTE ON FUNCTION
  -- chiamate dall'app
  public.export_my_data(), public.log_gdpr_event(text, text), public.delete_my_account(),
  public.get_my_patients(), public.get_my_caregivers(), public.get_my_caregiver_stats(),
  public.refresh_my_caregiver_stats(), public.create_family_invite(text, integer, integer),
  public.redeem_family_invite(text), public.log_patient_view(text),
  public.get_family_group_data(text, integer), public.reset_patient_history(text),
  public.check_downgrade_impact(text), public.perform_downgrade(text, text[], jsonb, jsonb),
  public.wellness_symptom_correlation(text, integer, integer),
  public.get_patient_dose_history(text, integer), public.revoke_my_consent(text),
  public.decrypt_therapy_note(text),
  -- usate da policy RLS e CHECK
  public.is_primary_of(text), public.is_caregiver_of(text), public.owns_patient(text),
  public.has_role(uuid, public.app_role), public.can_read_patient(text),
  public.therapy_belongs_to(text, text), public.patient_is_suspended(text),
  public.get_patient_owner_plan(text), public.can_access_therapy_photo(text),
  public.can_manage_therapy_photo(text), public.can_access_caregiver_avatar(text),
  public.array_max_element_length(text[])
TO authenticated;
-- Le funzioni create in futuro nascono chiuse: ogni migrazione dovrà concederle.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
