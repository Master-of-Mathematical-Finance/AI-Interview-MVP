# Supabase

This directory holds the local configuration for your Supabase project, along with the migrations, functions, and seed data you add over time. Commit it to version control, but leave out local CLI state such as `.temp/` and any file with secrets, like `functions/.env`.

Run `supabase --help` to see what the CLI can do, or read the [local development guide](https://supabase.com/docs/guides/local-development).

[Supabase](https://supabase.com) is an open source Postgres development platform.

## Checks

- `supabase test db` runs the pgTAP tests in `tests/database/`.
- `bash supabase/checks/smoke_prune_voice_calls.sh` (opt-in, after `supabase start`, on a local stack nothing else is testing on; up to a minute) checks that the scheduled `prune-voice-calls` job deletes a committed call that has left the hour.
