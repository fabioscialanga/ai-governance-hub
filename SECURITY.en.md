[Italiano](SECURITY.md) · **English**

# Security

## Project status

AI Governance Hub is a **prototype** published for demonstration purposes. It has had an internal review cycle (documented in [`docs/sicurezza/`](docs/sicurezza/), in Italian), but **no external, independent security test**. The outcome of every review round is in [`docs/sicurezza/06-verifica-owasp.md`](docs/sicurezza/06-verifica-owasp.md).

There is no public installation run by the author: whoever installs the platform is responsible for their own configuration, their own review and the data they put into it. **Do not use it in production with real data without your own review.**

## How to report a vulnerability

- Use the repository's **private vulnerability reporting** on GitHub (“Security” tab → “Report a vulnerability”). Do not open a public issue for a security defect.
- **Do not open a public issue** for a vulnerability that has not been fixed yet.
- Include: version or date of the code, component (backend, frontend, database, Wizard), steps to reproduce, the effect you observed and, if possible, a proposed fix.
- Only use your own installations, with the demo data. Do not try attacks on other people's installations.

The project is maintained by one person, in their spare time: you will get a reply as soon as possible, with no guaranteed timescale. People who report in good faith will be thanked in the release notes of the fix, if they wish.

## What is in scope

Useful reports cover:

- the **backend API** (`/api/v1`): sign-in, second factor, sessions, CSRF protection, rate limiting, invitations and password reset;
- **separation between organisations** (PostgreSQL Row-Level Security) and **separation of duties** (whoever carries out an action does not verify it, whoever is responsible for an AI use does not decide on their own reductions, and so on);
- the append-only **event log** and the chain of fingerprints;
- the **evidence store** (uploaded files);
- the **Wizard with the language model**: instructions hidden in documents or in the description (prompt injection), spending caps, data leakage;
- the **frontend**: XSS, security headers, content shown to other users.

## What is out of scope

- The **development** credentials published on purpose: passwords of the local database roles (`agh_app_dev`, `agh_owner_dev`), passwords of the demo users, the demo TOTP secret, the fake key `sk-ant-fake-sec-test` used in tests. They are for local use only and the server rejects them in production.
- Demo mode (`X-Demo-User`), which by design allows impersonating the test users and is off outside development.
- The static presentation site (`website/`) and the prototypes in `docs/design/`.
- The infrastructure, proxy, network and secret management of whoever installs it.

## Reference documents (in Italian)

- Threat model: [`docs/sicurezza/01-threat-model.md`](docs/sicurezza/01-threat-model.md)
- Security requirements: [`docs/sicurezza/02-requisiti-sicurezza.md`](docs/sicurezza/02-requisiti-sicurezza.md)
- Test strategy: [`docs/sicurezza/03-strategia-test.md`](docs/sicurezza/03-strategia-test.md)
- Internal OWASP reviews: [`docs/sicurezza/06-verifica-owasp.md`](docs/sicurezza/06-verifica-owasp.md)
- **Brief for the external test** (scope, environments, test accounts, rules): [`docs/sicurezza/07-mandato-pentest-esterno.md`](docs/sicurezza/07-mandato-pentest-esterno.md)
- Guidance for production: [`backend/README.md`](backend/README.md) and [`frontend/README.md`](frontend/README.md)
