#!/bin/sh
set -e

# Migrations run BEFORE the server accepts a request, so the schema is never
# behind the code that expects it. If they fail the container exits rather than
# serving against a stale database — a crash is a better outcome than a page
# that half-works and blames the data.
#
# `migrate deploy` is idempotent and takes an advisory lock, so this is safe on
# every restart and safe if a second instance is ever added.
echo "→ prisma migrate deploy"
npx prisma migrate deploy

# There is no reference-data step any more.
#
# This ran `npm run db:reference-data` to provision the ActivityType /
# DeliverableType taxonomy. That taxonomy was dropped (migration
# 20260904150000_drop_activity_taxonomy) and the script went with it — but this
# line stayed, and because of `set -e` above, `npm run db:reference-data`
# exiting 1 with "Missing script" meant the container STOPPED HERE and never
# reached `exec npm run start`. Migrating is now the whole of initialisation.
#
# `prisma db seed` must still never run here: it wipes fourteen tables and
# installs development credentials.

echo "→ next start"
exec npm run start
