#!/usr/bin/env bash
# Ripristina un backup in un progetto Supabase NUOVO, dopo `npx supabase db push`. Vedi BACKUP.md.
#   bash scripts/restore.sh familymed_AAAA-MM-GG_HHMM.tar.age chiave-privata.txt "postgresql://..."
set -euo pipefail
umask 077
file="${1:?file di backup}"; key="${2:?chiave privata age}"; db="${3:?indirizzo del database}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
age -d -i "$key" "$file" | tar -C "$work" -xf -
existing="$(psql "$db" -qAt -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM auth.users')"
[ "$existing" = 0 ] || { echo "Il database di destinazione contiene già $existing utenti: mi fermo." >&2; exit 1; }
# "replica": i trigger non partono, quindi niente notifiche doppie né scorte scalate di nuovo.
pg_restore --data-only --no-owner --no-privileges --file=- "$work/database.dump" \
  | { echo "SET session_replication_role = replica;"; cat; echo "REFRESH MATERIALIZED VIEW public.caregiver_dashboard_stats;"; } \
  | psql "$db" -q -v ON_ERROR_STOP=1 --single-transaction >/dev/null
echo "Nel backup:"; cat "$work/conteggi.txt"
echo "Nel database:"
psql "$db" -qAt -c "SELECT 'pazienti ' || (SELECT count(*) FROM public.patients) || E'\nterapie ' || (SELECT count(*) FROM public.therapies) || E'\nutenti ' || (SELECT count(*) FROM auth.users)"
if [ -d "$work/foto" ]; then mv "$work/foto" "./foto-da-ricaricare"; echo "Foto in ./foto-da-ricaricare (una cartella per bucket)"; fi
