# Contributing

For a bug, tell us what you expected, what happened, and your LUMA version, Windows version, and graphics card. A small made-up example is ideal. Leave out client photos, private paths, commercial presets, and your `luma.db`.

Before a pull request, run:

```sh
npm run typecheck
npm test
npm run test:gpu
npm run test:e2e
python scripts/audit_public.py
```

Tests draw their own photos and use temporary folders. The LUMA Remote checks need Playwright: set `LUMA_PLAYWRIGHT` to its `playwright-core` folder, or they're skipped.

Two rules matter most: **never write to an original**, and **never send a photo anywhere**. Please don't add tracking, accounts, or promotional text to exported work.

Good places to help: macOS testing, LUMA Remote on real tablets and phones, HEIC support, and preset compatibility.
