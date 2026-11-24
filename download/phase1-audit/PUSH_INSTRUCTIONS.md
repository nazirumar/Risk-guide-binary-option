# How to push the Phase 1 audit commit to GitHub

The sandbox could not push (no git credentials, no `gh` CLI, no GitHub token,
`api.github.com` returns 403). The commit is fully prepared locally and packaged
here in two equivalent forms.

Commit: `382c98c` — "docs: phase 1 multi-market foundation audit — 10 audit documents"
Parent: `18a5889` (current remote main HEAD). Content: **docs only** —
`docs/audit/*.md` (10 files) + `PROGRESS.md` (audit section appended).
No application code, schema, CI or Docker changes.

## Option A — apply the patch (recommended)

```bash
git clone https://github.com/nazirumar/Risk-guide-binary-option.git
cd Risk-guide-binary-option
git am /path/to/0001-docs-phase-1-multi-market-foundation-audit-10-audit-.patch
git push origin main
```

## Option B — fetch from the bundle

```bash
git clone /path/to/phase1-audit-main.bundle repo-audit
cd repo-audit
git checkout main   # contains 18a5889 + 382c98c
git remote add origin https://github.com/nazirumar/Risk-guide-binary-option.git
git push origin main
```

## After pushing — expected CI result

CI will run on the new commit. Expected outcome (documented in
`docs/audit/PHASE_1_TEST_BASELINE.md`): Install/Prisma-generate/Lint/Typecheck
pass; **"Unit + integration tests" still fails** (190 PrismaClientInitializationError
failures — no DATABASE_URL in the workflow; pre-existing, unrelated to this docs
commit); Build passes. Fixing that is backlog item P0-4 (add a postgres service
container or a DB-required skip guard).
