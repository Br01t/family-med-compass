#!/usr/bin/env bash
# Backup cifrato di database e foto. Uso e ripristino: BACKUP.md.
#   SUPABASE_DB_URL     stringa "Session pooler" di Supabase
#   BACKUP_PUBLIC_KEY   chiave pubblica age (age1...): chi fa il backup non può leggerlo
#   OUT_DIR             salva lì invece che su Cloudflare R2
#   R2_ENDPOINT, R2_BUCKET, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
#   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   per includere le foto
set -euo pipefail
umask 077
: "${SUPABASE_DB_URL:?}" "${BACKUP_PUBLIC_KEY:?}"
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
stamp="$(date -u +%Y-%m-%d_%H%M)"
mkdir "$work/data"

# Solo i dati: la struttura è già nelle migrazioni. Con gli account servono anche le tabelle di accesso.
pg_dump "$SUPABASE_DB_URL" --data-only --format=custom --no-owner --no-privileges \
  --table='public.*' --exclude-table-data='public.push_outbox' \
  --table=auth.users --table=auth.identities --table=auth.mfa_factors \
  --file="$work/data/database.dump"
psql "$SUPABASE_DB_URL" -qAt -v ON_ERROR_STOP=1 -c "
  SELECT 'pazienti ' || (SELECT count(*) FROM public.patients) || E'\nterapie ' || (SELECT count(*) FROM public.therapies)
      || E'\nutenti ' || (SELECT count(*) FROM auth.users)" > "$work/data/conteggi.txt"

if [ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ]; then
  node "$here/backup-photos.mjs" "$work/data/foto"
fi

file="familymed_$stamp.tar.age"
tar -C "$work/data" -cf - . | age -r "$BACKUP_PUBLIC_KEY" -o "$work/$file"
[ "$(stat -c %s "$work/$file")" -gt 1000 ] || { echo "Backup vuoto" >&2; exit 1; }

if [ -n "${OUT_DIR:-}" ]; then
  mv "$work/$file" "$OUT_DIR/$file"
else
  : "${R2_ENDPOINT:?}" "${R2_BUCKET:?}"
  aws s3 cp "$work/$file" "s3://$R2_BUCKET/$file" --endpoint-url "$R2_ENDPOINT" --only-show-errors
fi
echo "Backup riuscito: $file"
