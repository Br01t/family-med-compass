-- ============================================================================
-- Verifica in due passaggi applicata anche dal database
--
-- Prima chi aveva attivato l'MFA era protetto solo dalla schermata di login: con la
-- sola password si otteneva già una sessione valida per leggere tutto dalle API.
-- Ora, se l'account ha un fattore verificato, serve una sessione "aal2" (password +
-- codice). Chi non usa l'MFA non nota alcuna differenza.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.mfa_satisfied()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(auth.jwt()->>'aal', '') = 'aal2'
      OR NOT EXISTS (SELECT 1 FROM auth.mfa_factors f
                     WHERE f.user_id = auth.uid() AND f.status = 'verified');
$$;

-- Come auth.uid(), ma NULL finché manca il secondo passaggio.
CREATE OR REPLACE FUNCTION public.session_uid()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE WHEN public.mfa_satisfied() THEN auth.uid() END;
$$;

REVOKE ALL ON FUNCTION public.mfa_satisfied(), public.session_uid() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mfa_satisfied(), public.session_uid() TO authenticated, service_role;

-- Tabelle: policy RESTRICTIVE, si somma (AND) a quelle esistenti.
-- (SELECT ...) la fa valutare una volta per query e non per ogni riga.
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT c.relname FROM pg_class c
           WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relrowsecurity LOOP
    EXECUTE format('DROP POLICY IF EXISTS "mfa: secondo passaggio" ON public.%I', t);
    EXECUTE format('CREATE POLICY "mfa: secondo passaggio" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
                    USING ((SELECT public.mfa_satisfied())) WITH CHECK ((SELECT public.mfa_satisfied()))', t);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "mfa: secondo passaggio" ON storage.objects;
CREATE POLICY "mfa: secondo passaggio" ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.mfa_satisfied())) WITH CHECK ((SELECT public.mfa_satisfied()));

-- Le funzioni SECURITY DEFINER non passano dalle policy: usano session_uid().
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid, pg_get_functiondef(p.oid) AS def FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
             AND p.prorettype <> 'trigger'::regtype
             AND p.proname NOT IN ('mfa_satisfied', 'session_uid')
             AND p.prosrc LIKE '%auth.uid()%' LOOP
    EXECUTE replace(r.def, 'auth.uid()', 'public.session_uid()');
  END LOOP;
END $$;
