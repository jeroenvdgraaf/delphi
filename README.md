# Delphi

Signed expert opinions on the strength of cryptographic assumptions, collected in rounds and published as open data.
Run by Jeroen van de Graaf (ZKBR, DCC/UFMG), based on an initial idea jointly with Arjen K. Lenstra.
Background: J. van de Graaf and A. K. Lenstra, *Delphi: sharing assessments of cryptographic assumptions*, IACR ePrint 2024/157.

- `questions/round1.json`: the questionnaire (37 questions in sections A–G). A question's wording must not change once a round is open: add a new id or raise `v` instead.
- `src/index.js`: the Cloudflare Worker and one Durable Object (SQLite) with experts, requests to take part, answers (append-only, every revision kept), section self-assessments and rounds.
- `src/core.mjs`: validation, the quantum-rows rule, warnings for decreasing answers, tallies, CSV.
- Results are live: public as soon as answers are given.
- `public/`: About, Questionnaire (personal link `#t=…`), Results, Take part, Administration (`/admin`).

Exports (`/api/export.json`, `/api/export.csv`) never contain email addresses.

## Run locally

    ADMIN_KEY=some-long-secret node tools/server.mjs public 8790
    node --test tests/*.test.mjs

## Deploy

    npx wrangler deploy
    npx wrangler secret put ADMIN_KEY
