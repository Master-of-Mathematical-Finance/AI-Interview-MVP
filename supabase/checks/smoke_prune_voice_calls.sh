#!/usr/bin/env bash
# Opt-in smoke test (#95): the scheduled `prune-voice-calls` job deletes a
# committed call that has left the hour. pg_cron runs the job once a minute, so
# this waits up to 75 seconds. Needs `supabase start` first; DB_URL defaults to
# the local stack. Use a stack nothing else is testing on: a prune called by
# hand or by `supabase test db` could delete the call first. Exits 1 with the reason on failure.
#   bash supabase/checks/smoke_prune_voice_calls.sh
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
sql() { psql "$DB_URL" -X -q -t -A -v ON_ERROR_STOP=1 -c "$1"; }
USER_ID="$(sql "select gen_random_uuid()")"
cleanup() { sql "delete from auth.users where id = '$USER_ID'" >/dev/null || true; }
trap cleanup EXIT

[ "$(sql "select active from cron.job where jobname = 'prune-voice-calls'")" = "t" ] ||
  { echo "the prune-voice-calls job is not scheduled and active" >&2; exit 1; }

call_id="$(sql "
  insert into auth.users (id, email) values ('$USER_ID', 'prune-smoke-$USER_ID@mail.utoronto.ca');
  insert into public.interview_sessions (user_id, track_id)
    values ('$USER_ID', (select id from public.tracks where slug = 'mixed'));
  insert into public.voice_calls (session_id, user_id, started_at)
    select id, user_id, clock_timestamp() - interval '2 hours'
    from public.interview_sessions where user_id = '$USER_ID'
    returning id;" | tail -n 1)"
committed_at="$(sql "select clock_timestamp()")"
echo "committed expired call $call_id; waiting for the scheduled job"

# Gone isn't enough: the job itself must have run, and succeeded, since the commit.
for _ in $(seq 1 75); do
  gone="$(sql "select not exists (select from public.voice_calls where id = $call_id)")"
  ran="$(sql "select exists (select from cron.job_run_details d join cron.job j using (jobid)
    where j.jobname = 'prune-voice-calls' and d.status = 'succeeded' and d.start_time > '$committed_at')")"
  if [ "$gone $ran" = "t t" ]; then
    echo "OK: the scheduled prune-voice-calls run deleted it"
    exit 0
  fi
  sleep 1
done
echo "after 75 s: call $call_id deleted: $gone; a scheduled prune succeeded since it was committed: $ran" >&2
sql "select status, return_message, start_time from cron.job_run_details d
     join cron.job j using (jobid) where j.jobname = 'prune-voice-calls'
     order by start_time desc limit 3" >&2 || true
exit 1
