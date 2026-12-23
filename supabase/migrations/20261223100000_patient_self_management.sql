-- Il paziente con un proprio account gestisce da solo terapie, scorte e scheda medica finché
-- non c'è un caregiver principale. Ripetibile senza danni.

-- ---------- 1. Chi gestisce ----------
CREATE OR REPLACE FUNCTION public.is_primary_of(_patient_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.patients p
    CROSS JOIN LATERAL (SELECT EXISTS (
      SELECT 1 FROM public.caregiver_patients cp
      WHERE cp.patient_id = p.id AND cp.caregiver_id = p.primary_caregiver_id AND cp.suspended_at IS NULL
    ) AS active) prim
    WHERE p.id = _patient_id AND (
      p.owner_user_id = public.session_uid()
      OR (p.primary_caregiver_id = public.session_uid() AND prim.active)
      OR (p.user_id = public.session_uid() AND p.owner_user_id IS NULL AND NOT prim.active)
    ));
$$;

-- Chi è uscito dal gruppo non è più titolare di nulla.
CREATE OR REPLACE FUNCTION public.owns_patient(_patient_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.patients p
    WHERE p.id = _patient_id AND (
      p.user_id = public.session_uid()
      OR p.owner_user_id = public.session_uid()
      OR (p.owner_user_id IS NULL AND p.primary_caregiver_id = public.session_uid() AND EXISTS (
            SELECT 1 FROM public.caregiver_patients cp
            WHERE cp.patient_id = p.id AND cp.caregiver_id = p.primary_caregiver_id AND cp.suspended_at IS NULL))
    ));
$$;

-- ---------- 2. Uscita o rimozione dal gruppo ----------
-- Prima il ruolo restava a chi era uscito: nessuno poteva più gestire le terapie. Restavano
-- validi anche i codici che aveva generato, con cui poteva rientrare.
CREATE OR REPLACE FUNCTION public.trg_member_left() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.patients SET primary_caregiver_id = NULL
    WHERE id = OLD.patient_id AND primary_caregiver_id = OLD.caregiver_id
      -- i vecchi pazienti senza alcun titolare li elimina delete_my_account, che li cerca così
      AND (user_id IS NOT NULL OR owner_user_id IS NOT NULL);
  DELETE FROM public.family_invites
    WHERE patient_id = OLD.patient_id AND created_by = OLD.caregiver_id AND uses < max_uses;
  DELETE FROM public.dose_reminder_prefs WHERE patient_id = OLD.patient_id AND user_id = OLD.caregiver_id;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_member_left ON public.caregiver_patients;
CREATE TRIGGER trg_member_left AFTER DELETE ON public.caregiver_patients
  FOR EACH ROW EXECUTE FUNCTION public.trg_member_left();

-- Chi perde il ruolo di principale perde anche i codici ancora da usare.
CREATE OR REPLACE FUNCTION public.trg_primary_lost() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM public.family_invites
    WHERE patient_id = OLD.id AND created_by = OLD.primary_caregiver_id AND uses < max_uses
      AND created_by IS DISTINCT FROM OLD.owner_user_id AND created_by IS DISTINCT FROM OLD.user_id;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_primary_lost ON public.patients;
CREATE TRIGGER trg_primary_lost AFTER UPDATE OF primary_caregiver_id ON public.patients
  FOR EACH ROW WHEN (OLD.primary_caregiver_id IS NOT NULL AND OLD.primary_caregiver_id IS DISTINCT FROM NEW.primary_caregiver_id)
  EXECUTE FUNCTION public.trg_primary_lost();

UPDATE public.patients p SET primary_caregiver_id = NULL
WHERE p.primary_caregiver_id IS NOT NULL AND p.user_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.caregiver_patients cp
                  WHERE cp.patient_id = p.id AND cp.caregiver_id = p.primary_caregiver_id);

-- I dati sono del paziente: chi ha un proprio account può togliere l'accesso a chiunque.
DROP POLICY IF EXISTS "cp: patient can remove caregiver" ON public.caregiver_patients;
CREATE POLICY "cp: patient can remove caregiver" ON public.caregiver_patients FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.patients p
                 WHERE p.id = caregiver_patients.patient_id AND p.user_id = (SELECT auth.uid())));

-- Si inserisce da solo nel gruppo solo chi ha creato il paziente; gli altri entrano col codice.
DROP POLICY IF EXISTS "cp: primary can self-insert" ON public.caregiver_patients;
CREATE POLICY "cp: primary can self-insert" ON public.caregiver_patients FOR INSERT TO authenticated
  WITH CHECK (caregiver_id = (SELECT auth.uid()) AND EXISTS (
    SELECT 1 FROM public.patients p WHERE p.id = patient_id AND p.owner_user_id = (SELECT auth.uid())));

-- ---------- 3. Inviti: chi entra gestisce o segue soltanto ----------
ALTER TABLE public.family_invites ADD COLUMN IF NOT EXISTS as_primary boolean NOT NULL DEFAULT true;

DROP FUNCTION IF EXISTS public.create_family_invite(text, integer, integer);
CREATE OR REPLACE FUNCTION public.create_family_invite(
  _patient_id text, _ttl_minutes integer DEFAULT 1440, _max_uses integer DEFAULT 1, _as_primary boolean DEFAULT true
) RETURNS public.family_invites
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_row public.family_invites;
  v_attempt int := 0;
BEGIN
  IF NOT public.is_primary_of(_patient_id) AND NOT EXISTS (
    SELECT 1 FROM public.patients p WHERE p.id = _patient_id AND p.user_id = public.session_uid()) THEN
    RAISE EXCEPTION 'Non autorizzato a creare inviti per questo paziente' USING ERRCODE = '42501';
  END IF;
  IF _ttl_minutes IS NULL OR _ttl_minutes <= 0 THEN _ttl_minutes := 1440; END IF;
  IF _max_uses IS NULL OR _max_uses <= 0 THEN _max_uses := 1; END IF;
  LOOP
    v_attempt := v_attempt + 1;
    BEGIN
      INSERT INTO public.family_invites (code, patient_id, created_by, expires_at, max_uses, as_primary)
      VALUES (upper(translate(substr(encode(gen_random_bytes(10), 'base64'), 1, 8), '01OIl+/=', 'ABCDEFGH')),
              _patient_id, public.session_uid(), now() + make_interval(mins => _ttl_minutes), _max_uses,
              COALESCE(_as_primary, true))
      RETURNING * INTO v_row;
      RETURN v_row;
    EXCEPTION WHEN unique_violation THEN
      IF v_attempt > 8 THEN RAISE; END IF;
    END;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.create_family_invite(text, integer, integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_family_invite(text, integer, integer, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.redeem_family_invite(_code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := public.session_uid();
  v_invite public.family_invites;
  v_problem text; v_errcode text; v_status text := '400';
BEGIN
  IF NOT public.has_role(v_uid, 'caregiver') THEN
    RAISE EXCEPTION 'Solo un caregiver può usare un codice invito' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM public.audit_log WHERE actor_id = v_uid AND action = 'invite_redeem_failed'
        AND created_at > now() - interval '10 minutes') >= 8 THEN
    PERFORM set_config('response.status', '429', true);
    RETURN jsonb_build_object('message', 'Troppi tentativi. Riprova tra qualche minuto.', 'code', '42501');
  END IF;

  SELECT * INTO v_invite FROM public.family_invites WHERE code = upper(trim(_code)) FOR UPDATE;
  IF NOT FOUND THEN v_problem := 'Codice non valido'; v_errcode := 'P0002';
  ELSIF v_invite.expires_at < now() THEN v_problem := 'Codice scaduto'; v_errcode := 'P0003';
  ELSIF v_invite.uses >= v_invite.max_uses THEN v_problem := 'Codice già utilizzato'; v_errcode := 'P0004';
  END IF;
  IF v_problem IS NOT NULL THEN
    INSERT INTO public.audit_log(actor_id, actor_name, action, entity_type, entity_id, summary)
    VALUES (v_uid, COALESCE(public.audit_actor_name(v_uid), 'Utente'), 'invite_redeem_failed', 'family_invite',
            v_invite.id::text, 'Tentativo di ingresso: ' || lower(v_problem));
    PERFORM set_config('response.status', v_status, true);
    RETURN jsonb_build_object('message', v_problem, 'code', v_errcode);
  END IF;

  -- Fa già parte del gruppo: il codice resta valido per un'altra persona.
  IF EXISTS (SELECT 1 FROM public.caregiver_patients
             WHERE caregiver_id = v_uid AND patient_id = v_invite.patient_id) THEN
    RETURN to_jsonb(v_invite.patient_id);
  END IF;

  INSERT INTO public.caregiver_patients (caregiver_id, patient_id) VALUES (v_uid, v_invite.patient_id);
  IF v_invite.as_primary THEN
    UPDATE public.patients SET primary_caregiver_id = v_uid
      WHERE id = v_invite.patient_id AND owner_user_id IS NULL AND primary_caregiver_id IS NULL;
  END IF;
  UPDATE public.family_invites SET uses = uses + 1, used_by = v_uid, used_at = now() WHERE id = v_invite.id;
  RETURN to_jsonb(v_invite.patient_id);
END $$;

-- Un principale nominato vede e revoca gli inviti del paziente come chi l'ha creato.
DROP POLICY IF EXISTS "invites: owner or primary read" ON public.family_invites;
CREATE POLICY "invites: owner or primary read" ON public.family_invites FOR SELECT TO authenticated
  USING (public.is_primary_of(patient_id) OR public.owns_patient(patient_id));
DROP POLICY IF EXISTS "invites: owner or primary delete" ON public.family_invites;
CREATE POLICY "invites: owner or primary delete" ON public.family_invites FOR DELETE TO authenticated
  USING (public.is_primary_of(patient_id) OR public.owns_patient(patient_id));

-- ---------- 4. Avvisi al paziente che si gestisce da solo ----------
CREATE OR REPLACE FUNCTION public.notify_low_stock(_therapy_id text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.notifications
    (target_user_id, kind, severity, title, message, patient_id, therapy_id, dose_key)
  SELECT r.uid, 'low_stock', 'warning', left('Scorta bassa: ' || t.name, 200),
         'Restano ' || replace(trim_scale(t.pills_remaining::numeric)::text, '.', ',') || ' unità' || CASE WHEN r.uid = p.user_id THEN '' ELSE ' per ' || p.name END
           || '. Programma il riordino.',
         p.id, t.id, t.id || '@lowstock@' || to_char(now() AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD')
  FROM public.therapies t JOIN public.patients p ON p.id = t.patient_id
  CROSS JOIN LATERAL (
    SELECT cp.caregiver_id AS uid FROM public.caregiver_patients cp WHERE cp.patient_id = p.id AND cp.suspended_at IS NULL
    UNION
    SELECT p.user_id WHERE p.user_id IS NOT NULL AND p.owner_user_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM public.caregiver_patients cp
      WHERE cp.patient_id = p.id AND cp.caregiver_id = p.primary_caregiver_id AND cp.suspended_at IS NULL)
  ) r
  WHERE t.id = _therapy_id AND t.pills_remaining <= COALESCE(t.low_stock_threshold, 10)
  ON CONFLICT DO NOTHING;
$$;

-- "Un familiare potrebbe scriverti" solo se c'è davvero qualcuno nel gruppo.
CREATE OR REPLACE FUNCTION public.trg_notification_alone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.caregiver_patients
                 WHERE patient_id = NEW.patient_id AND suspended_at IS NULL) THEN
    NEW.message := replace(NEW.message, ' Un familiare potrebbe scriverti per sapere come stai.', '');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_notification_alone ON public.notifications;
CREATE TRIGGER trg_notification_alone BEFORE INSERT ON public.notifications
  FOR EACH ROW WHEN (NEW.kind IN ('missed', 'skipped')) EXECUTE FUNCTION public.trg_notification_alone();

-- ---------- 5. Azzerare lo storico non cambia le scorte ----------
-- Prima le riportava a "confezioni comprate da sempre x unità": un numero falso.
CREATE OR REPLACE FUNCTION public.reset_patient_history(_patient_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_events int; v_notif int; v_stock int;
BEGIN
  IF NOT public.owns_patient(_patient_id) THEN
    RAISE EXCEPTION 'Non puoi azzerare lo storico di questo paziente' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.events WHERE patient_id = _patient_id;
  GET DIAGNOSTICS v_events = ROW_COUNT;
  DELETE FROM public.notifications WHERE patient_id = _patient_id;
  GET DIAGNOSTICS v_notif = ROW_COUNT;
  DELETE FROM public.stock_movements WHERE therapy_id IN (SELECT id FROM public.therapies WHERE patient_id = _patient_id);
  GET DIAGNOSTICS v_stock = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'patient_id', _patient_id, 'reset_at', now(),
    'events_deleted', v_events, 'notif_deleted', v_notif, 'stock_deleted', v_stock);
END $$;

-- ---------- 6. Eliminare l'account ----------
-- Se un caregiver principale eliminava l'account ed era l'unico del gruppo, spariva anche il
-- paziente che aveva un proprio account, con tutte le sue terapie.
DO $$
DECLARE v_src text := pg_get_functiondef('public.delete_my_account()'::regprocedure);
        v_new text;
BEGIN
  IF v_src LIKE '%and user_id is null%' THEN RETURN; END IF;
  v_new := replace(v_src, 'where owner_user_id is null and primary_caregiver_id = v_uid',
                          'where owner_user_id is null and user_id is null and primary_caregiver_id = v_uid');
  IF v_new = v_src THEN RAISE EXCEPTION 'delete_my_account: testo atteso non trovato'; END IF;
  EXECUTE v_new;
END $$;

-- ---------- 7. Registro attività ----------
CREATE OR REPLACE FUNCTION public.trg_audit_patient_primary() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_name text := COALESCE(public.audit_actor_name(auth.uid()), 'Sistema');
BEGIN
  IF NEW.primary_caregiver_id IS NOT DISTINCT FROM OLD.primary_caregiver_id
     OR public.patient_plan(NEW.id) <> 'max' THEN RETURN NEW; END IF;
  INSERT INTO public.audit_log(patient_id, actor_id, actor_name, action, entity_type, entity_id, summary)
  VALUES (NEW.id, auth.uid(), v_name, 'primary_changed', 'patient', NEW.id,
    CASE WHEN NEW.primary_caregiver_id IS NULL
         THEN COALESCE(public.audit_actor_name(OLD.primary_caregiver_id), 'Un caregiver') || ' non è più caregiver principale'
         ELSE v_name || ' ha nominato ' || COALESCE(public.audit_actor_name(NEW.primary_caregiver_id), 'un caregiver')
              || ' caregiver principale' END);
  RETURN NEW;
END $$;

-- ---------- 8. Ruolo ed email dell'account ----------
-- Dal client si poteva passare da paziente a caregiver (e viceversa) o cambiare l'email salvata.
CREATE OR REPLACE FUNCTION public.guard_profile_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    NEW.role := OLD.role;
    NEW.email := OLD.email;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a_guard_profile_identity ON public.profiles;
CREATE TRIGGER a_guard_profile_identity BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_identity();

CREATE OR REPLACE FUNCTION public.guard_user_role() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.session_uid() IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.profiles WHERE id = NEW.user_id AND role::text <> NEW.role::text) THEN
    RAISE EXCEPTION 'Il ruolo dell''account non è modificabile' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a_guard_user_role ON public.user_roles;
CREATE TRIGGER a_guard_user_role BEFORE INSERT OR UPDATE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.guard_user_role();

-- ---------- 9. Avvisi al gestore (Slack) ----------
-- Un avviso per tipo ogni ora, anche se il server gira in più copie.
CREATE TABLE IF NOT EXISTS public.owner_alerts (
  key text PRIMARY KEY,
  sent_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.owner_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.owner_alerts FROM anon, authenticated;
CREATE OR REPLACE FUNCTION public.claim_owner_alert(_key text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH claimed AS (
    INSERT INTO public.owner_alerts AS a (key) VALUES (left(_key, 100))
    ON CONFLICT (key) DO UPDATE SET sent_at = now() WHERE a.sent_at < now() - interval '1 hour'
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM claimed);
$$;
REVOKE ALL ON FUNCTION public.claim_owner_alert(text), public.guard_user_role(), public.guard_profile_identity()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_owner_alert(text) TO service_role;

-- ---------- 10. Mezze compresse ----------
-- Dosi e scorte con i decimali (0,5 = mezza compressa): prima erano solo numeri interi.
DO $$
DECLARE v_def text; v_view text; v_index text;
BEGIN
  IF (SELECT data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'therapies' AND column_name = 'quantity') = 'numeric' THEN RETURN; END IF;

  -- Il tipo di una colonna non si cambia finché la usano una vista o un trigger: si ricreano uguali.
  v_view := pg_get_viewdef('public.caregiver_dashboard_stats'::regclass);
  SELECT string_agg(indexdef, ';') INTO v_index FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'caregiver_dashboard_stats';
  DROP MATERIALIZED VIEW public.caregiver_dashboard_stats;
  DROP TRIGGER IF EXISTS trg_audit_therapies ON public.therapies;
  ALTER TABLE public.therapies
    ALTER COLUMN quantity TYPE numeric(8,2), ALTER COLUMN pills_remaining TYPE numeric(10,2);
  ALTER TABLE public.stock_movements ALTER COLUMN delta TYPE numeric(10,2);
  EXECUTE 'CREATE MATERIALIZED VIEW public.caregiver_dashboard_stats AS ' || v_view;
  EXECUTE v_index;
  -- come prima: la leggono solo le funzioni del database
  REVOKE ALL ON public.caregiver_dashboard_stats FROM anon, authenticated;
  GRANT SELECT ON public.caregiver_dashboard_stats TO service_role;
  CREATE TRIGGER trg_audit_therapies
    AFTER INSERT OR DELETE OR UPDATE OF name, dosage, quantity, times, suspended, active, end_date ON public.therapies
    FOR EACH ROW EXECUTE FUNCTION public.trg_audit_therapies();

  v_def := pg_get_functiondef('public.handle_dose_taken()'::regprocedure);
  IF v_def NOT LIKE '%v_delta int; v_before int; v_after int;%' THEN RAISE EXCEPTION 'handle_dose_taken: testo atteso non trovato'; END IF;
  EXECUTE replace(v_def, 'v_delta int; v_before int; v_after int;', 'v_delta numeric; v_before numeric; v_after numeric;');

  v_def := pg_get_functiondef('public.change_therapy_stock(text, integer, integer, text)'::regprocedure);
  DROP FUNCTION public.change_therapy_stock(text, integer, integer, text);
  v_def := replace(replace(replace(replace(v_def, 'RETURNS integer', 'RETURNS numeric'), 'v_after int;', 'v_after numeric;'),
    '_remove_units integer DEFAULT 0', '_remove_units numeric DEFAULT 0'),
    'Solo il caregiver principale può modificare le scorte', 'Solo chi gestisce le terapie può modificare le scorte');
  IF v_def LIKE '%v_after int;%' OR v_def LIKE '%_remove_units integer%' THEN RAISE EXCEPTION 'change_therapy_stock: testo atteso non trovato'; END IF;
  EXECUTE v_def;
END $$;
REVOKE ALL ON FUNCTION public.change_therapy_stock(text, integer, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.change_therapy_stock(text, integer, numeric, text) TO authenticated;

REVOKE ALL ON FUNCTION public.trg_member_left(), public.trg_primary_lost(), public.trg_notification_alone(),
  public.notify_low_stock(text) FROM PUBLIC, anon, authenticated;
NOTIFY pgrst, 'reload schema';
