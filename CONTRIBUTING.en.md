[Italiano](CONTRIBUTING.md) · **English**

# Contributing

Thank you for your interest. AI Governance Hub is a personal project maintained by one person: contributions are welcome, but replies may take time.

## Before you start

- For a **vulnerability**, do not open a public issue: follow [`SECURITY.en.md`](SECURITY.en.md).
- For a bug or an idea, open an issue first and describe the case: what you expected, what happens, how to reproduce it with the demo data.
- For large changes, agree on the approach in the issue first.

## Project rules

- **Language**: interface, documents and comments are in plain Italian. Every screen must tell the person using it straight away what to do.
- **The rules live in the server**: permissions, separation of duties, calculations and deadlines are decided in the backend, never only in the frontend.
- **The assistant proposes, people decide**: no change may let the language model approve, confirm or write to the log.
- **No real data**: in tests, examples and reports use only made-up data (`.example` domains). Never real keys, passwords or `.env` files.
- **No third-party content**: do not add texts, templates, images or fonts copied from books, publishers or other products, nor material with an unclear licence.
- **Legal references**: always give the official source (article and act) and remember that they are for information only.

## How to propose a change

1. Create a branch from the main branch.
2. Set up the environment as described in [`README.en.md`](README.en.md).
3. Add or update the tests for the case you are changing.
4. Before submitting, run at least:
   - `backend/`: `npm run typecheck` and `npm test`
   - `frontend/`: `npm run typecheck` and `npm test`
   - if you change permissions, sign-in or data across organisations: the suite in `tests/` (see [`tests/README.md`](tests/README.md), in Italian)
5. If you change the API, update the contract in `docs/contratto-api*.md` and `backend/openapi.yaml`.
6. Open the pull request explaining why, not just what.

By submitting a contribution you agree that it is distributed under the same licence as the project (see `LICENSE`, once it is there).

In every project space the [`CODE_OF_CONDUCT.en.md`](CODE_OF_CONDUCT.en.md) applies.
