# Database migrations

Production already applied `db/schema.sql` as Supabase migration `initial_schema`.
Do not paste `schema.sql` again on that project.

Apply later files in number order in the Supabase SQL editor:

1. `0002_owner_live.sql` — owner live monitor RPC, and `floor` now returns `round_to`.

Name new files `NNNN_short_name.sql` (next number after the highest file here).
Each file must be forward-only and safe to apply on top of everything before it.
After adding a migration, copy the same changes into `db/schema.sql` so a fresh install still gets the full schema in one run.

`test/fixtures/initial_schema.sql` is the original applied schema, kept so tests can prove a migration still applies on production's starting point.
