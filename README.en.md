<p align="center">
  <img src="docs/img/banner-en.png" alt="AI Governance Hub: Leo and Sofi around the AI governance table" width="100%">
</p>

<p align="center"><a href="README.md">Italiano</a> · <b>English</b></p>

<h1 align="center">AI Governance Hub</h1>

<p align="center">
  <b>How many AI systems does your organisation use? And who is accountable for them?</b><br>
  An open, free web platform to answer those two questions in plain words.
</p>

<p align="center">
  <a href="https://ai-governance-hub-italia.netlify.app/en/">🌐 Website</a> ·
  <a href="https://ai-governance-hub-demo-it.netlify.app/">🧪 Demo with sample data</a> ·
  <a href="website/en/manual/AI-Governance-Hub-Manual.pdf">📘 Illustrated manual</a> ·
  <a href="docs/installazione.en.md">🚀 Installation</a> ·
  <a href="#what-it-does-today">✨ What it does</a> ·
  <a href="#security-where-we-are">🔒 Security</a>
</p>

## Hi, we are Leo and Sofi 👋

We will walk you through it. The idea is simple:

1. **You describe a project** to the **AI Act Wizard**, in your own words. Three lines are enough.
2. **You get a proposal**: how it is classified under the EU AI Act, what is needed and why.
3. **Everyone sees their own page**: what is theirs to do today, by when and why.
4. **Everything stays on record**: who decided, when and for what reason.

Decisions always stay with people: the platform helps them not to lose track.

<table>
  <tr>
    <td width="33%"><img src="website/manuale/img/en/wz-proposta.png" alt="The AI Act Wizard proposes how a project is classified"></td>
    <td width="33%"><img src="website/manuale/img/en/dash-caio.png" alt="The Dashboard says what is yours to do today"></td>
    <td width="33%"><img src="website/manuale/img/en/mappa.png" alt="The risk map of AI uses"></td>
  </tr>
  <tr>
    <td align="center"><b>The AI Act Wizard</b><br>Describe, answer, get the proposal</td>
    <td align="center"><b>Your Dashboard</b><br>“Your turn: 3 things”</td>
    <td align="center"><b>The risk map</b><br>Every use has an owner</td>
  </tr>
</table>

## See it in action 🎬

<p align="center">
  <a href="docs/video/Giulia-EN.mp4"><img src="docs/img/video-giulia-en.jpg" alt="Demo video: we follow Giulia, who owns an AI project" width="80%"></a><br>
  <b><a href="docs/video/Giulia-EN.mp4">▶ Watch the video (4 minutes)</a></b> · <a href="docs/video/Giulia-EN.srt">subtitles</a><br>
  <sub>We follow Giulia, who owns an AI project: from the Wizard to the decision, with demo data.</sub>
</p>

> **Good to know.** This is an open project under continuous development, not a product for sale. Legal texts and proposed classifications are **for information only**: they are not legal advice. Before using it with real data, read the [Security](#security-where-we-are) section.

---

## Who it is for

- People in a company or public body who work on **AI governance** (CAIO, compliance, DPO, security, procurement, HR, audit) and want to see how obligations can be turned into concrete tasks.
- Developers who want an example of a **multi-organisation** application with separation of duties enforced by the server, a log that cannot be rewritten, and an assistant based on a language model kept "on a leash".

## What it does today

Features that are in the code and have been tried with the demo data:

- **AI Act Wizard**: a free description (also by dictation, where the browser allows it), short questions one at a time, a classification proposal with the reasons and the documents needed. The rules are versioned; the assistant based on the language model proposes but does not decide, and without a model key the Wizard carries on in guided form. The proposal goes through a review by Compliance.
- **Register of AI uses** with a record for each use, a portfolio map by risk, obligations calculated from a catalogue of requirements by role and category.
- **Risk, controls and documentation**: requirement → control → evidence → decision chain, with evidence upload.
- **My tasks**: everyone sees what they have to do, by when and why; decisions with conditions ("gates") checked by the server.
- **Incidents and corrective actions**: reporting, severity, containment, required notifications with their deadlines, a single register of actions with verification by another person.
- **Vendors**: assessments, contracts, service levels also measured by the organisation, disputes, renewals.
- **Human oversight**: decision points where a person must really examine the result, with signals of merely formal sign-off.
- **Independent audits**: plan, engagements, findings, a check on the independence of the auditor.
- **Board report** generated from the registers, with the decisions requested.
- **People and skills**: qualifications with evidence and an expiry date; aggregate data shown only above a minimum number of people.
- **Unauthorised AI use**: reporting, also anonymous, and case handling.
- **Safeguards** that can be switched on one at a time for each organisation; **organisation history**, append-only, with a verifiable chain of fingerprints.
- **Sign-in**: e-mail and password, second factor (TOTP), server-side sessions, invitations, password reset, administration of users and roles with immediate effect; confirmation by a second person is an option, off by default.
- **Sign-in security**: a plain-words list of sign-in and administration events, for those responsible.
- **Interface: Italian and English** (some texts generated by the server are still in Italian). The IT/EN selector is at the bottom of the menu and on the sign-in page.

Newer features, present in essential form and tested less thoroughly (see `docs/sicurezza/`, in Italian):

- **Initiatives and value**: costs, expected and measured benefits, with a mandatory baseline value.
- **Comparison** between groups of AI uses within the organisation, with values hidden below a minimum threshold.
- **Culture and adoption** and **stories of use** told by people, published without an author.
- **Integrations with the company chat** for alerts, with approval by a second person. Real sending has not been tested.
- **E-mail notifications**: off until a mail server is configured. Real sending has not been tested.
- **Post-quantum readiness** of the log (see `docs/sicurezza/08-crittografia-e-post-quantum.md`). We do not claim it is resistant to quantum computers.

## Coming soon (not there yet)

- Company sign-in with **SSO** (today there is only the hook point in the code).
- **Environmental footprint**: designed, not built.
- An **external, independent security test** (see below).

---

## Try it locally

### Prerequisites

- **Node.js 24.7 or later** (the backend requires it in `backend/package.json`) and npm.
- **Docker** (with Docker Compose) for the PostgreSQL 16 database.
- Optional: an Anthropic API key, only if you want the Wizard assistant. Without a key the Wizard works in guided form.

### Installation with Docker and first account (no knowledge of the code needed)

```bash
node scripts/setup-env.mjs                        # creates .env with random keys (never overwrites)
docker compose up -d --build                      # database + migrations + server + web pages on http://localhost:8480
docker compose run --rm admin npm run setup       # new organisation and its system administrator
```

Whoever installs becomes the **system administrator** (in the application the role is called «Amministratore degli
accessi», access administrator: it manages people and access, it takes no governance decisions). The command only asks
for organisation, name, e-mail and an estimate of AI uses; the CAIO and the other roles are created later, from the
application. Step-by-step guide, from prerequisites to a working organisation (second person, roles, modules), with backup,
upgrade and administrator recovery: [`docs/installazione.en.md`](docs/installazione.en.md). What is said under
"Security" below applies: the project is not verified for real data. Building the images and testing on a clean
machine are still to be done.

### Quickest way: frontend only, with sample data (no database)

```bash
cd frontend
npm ci
cp .env.example .env.mock          # PowerShell: Copy-Item .env.example .env.mock
npm run dev:mock                   # http://localhost:5173
```

All API calls are served in the browser from made-up data (folder `frontend/src/mocks`). You get in by choosing a demo user, or with the demo password `Accesso-Demo-2026`.

### Full application (backend + database + frontend)

From the `backend/` folder:

```bash
npm ci
cp .env.example .env               # PowerShell: Copy-Item .env.example .env
npm run db:up                      # PostgreSQL 16 in Docker on 127.0.0.1:5433
npm run db:seed                    # WIPES the development database, applies the migrations and loads the demo data
npm run db:seed:oversight          # demo data for human oversight
npm run db:seed:assurance          # demo data for independent audits
npm run dev                        # API on http://127.0.0.1:3000
```

In a second terminal, from the `frontend/` folder:

```bash
npm ci
npm run dev                        # http://localhost:5173 (forwards /api to the backend on port 3000)
```

Notes:

- The example `.env` file contains **development credentials only** (`agh_app_dev`, `agh_owner_dev`), valid for the local database in Docker. Never use them anywhere else.
- The demo data covers two made-up organisations (Alfa S.p.A. and Beta S.r.l.). People and e-mail addresses are fictitious (`.example` domain). The shared password of the demo users is `Accesso-Demo-2026`; for some roles the second factor is set up at first sign-in.
- The seed is built on 30 November 2026: to see exactly the same deadlines, set `REFERENCE_DATE=2026-11-30` in `.env`.
- The Wizard assistant is switched on from the platform's administration area (Administration › Wizard assistant: the key stays encrypted on the server). Alternatively, add `ANTHROPIC_API_KEY=...` **only in your own** `backend/.env` (never in a published file). The backend has spending caps per session and per day (`WIZARD_AI_MAX_*`).
- If the Docker volume existed before the `backend/docker/initdb/01-roles.sql` script: `docker compose down -v` and then `npm run db:up`.
- All the details (variables, production, proxy, administrator recovery): [`backend/README.md`](backend/README.md) and [`frontend/README.md`](frontend/README.md) (in Italian).

### Without demo mode

The mode with demo users only works in development. With `NODE_ENV` other than `development`/`test` the server behaves as production: demo mode off, secure cookies, `AUTH_MFA_ENCRYPTION_KEY` mandatory and limits on all parameters checked at start-up. A new, empty organisation with its first administrator is created with `npm run setup` (from `backend/`, see [`docs/installazione.en.md`](docs/installazione.en.md)); `npm run auth:create-admin` remains the administrator recovery path (see `backend/README.md`).

---

## Running the tests

| Where | Command | What you need |
|---|---|---|
| `backend/` | `npm test` | Docker database running; wipes and refills the `agh_test` database |
| `backend/` | `npx vitest run --config vitest.mvp3.config.ts` | tests for the "people and skills" part, on a database of their own |
| `backend/` | `npm run typecheck` | — |
| `frontend/` | `npm test` | nothing: it uses the sample data |
| `tests/` | `npm test` | "black box" suite against a running backend instance |

The suite in `tests/` runs against a **dedicated instance** (port 3100, separate database), not against the development one: the `tests/scripts/sec-env.ps1` script (PowerShell) prepares it, and the Wizard tests with the model use a local fake model. Full instructions in [`tests/README.md`](tests/README.md) (in Italian).

The Wizard test bench (`wizard-eval/`) is described in [`wizard-eval/README.md`](wizard-eval/README.md). Careful: some of its commands call the real model and cost money.

---

## Folder structure

```
backend/        REST API (Node, TypeScript, Fastify 5, PostgreSQL 16 with Row-Level Security, Drizzle ORM, zod)
  drizzle/        SQL migrations
  src/            code: domain rules, workflows, Wizard, safeguards, sign-in
  test/           backend tests (Vitest) · test-mvp3/ tests for the people part
frontend/       web application (React 19, Vite, TanStack Query); src/mocks = sample data for demo mode
tests/          "black box" security and contract suite against the API
wizard-eval/    independent test bench for the Wizard rules and assistant
website/        static presentation site (one page, no build)
docs/           (in Italian)
  analisi/        functional design; tassonomia.json is the requirements catalogue read by the backend
  contratto-api*.md  API contracts · backend/openapi.yaml OpenAPI specification
  sicurezza/      threat model, requirements, test strategy, internal OWASP reviews, brief for the external test
  manuale/        illustrated user manual, as PDF (Italian and English); the web version is in website/manuale/ and website/en/manual/
  design/         static screen prototypes
```

---

## Security: where we are

- The project has had **one internal review cycle** inspired by OWASP: threat model, requirements, automated security tests and several review rounds carried out by an AI agent with access to the code and to a test instance with fake data. Everything is documented in [`docs/sicurezza/`](docs/sicurezza/) (in Italian).
- **No external, independent security test has been carried out.** The brief for one is ready in [`docs/sicurezza/07-mandato-pentest-esterno.md`](docs/sicurezza/07-mandato-pentest-esterno.md).
- **Do not use the platform in production or with real data** without your own security review, your own production configuration and your own legal assessment.
- To report a vulnerability: [`SECURITY.en.md`](SECURITY.en.md).

### What the default mode protects and what it does not

> Security is checked at every release with documented internal tests (folder `docs/sicurezza`, in Italian); an independent external review has not been done yet. Before using the platform with real data, carry out your own security review, your own configuration and a legal assessment, as with any open software.

Each organisation has an option, **strict access governance**, which is **off** at the start. While it is off, whoever is an **access administrator** manages people and roles alone and with immediate effect, as in an ordinary application. This is meant to let you start quickly; you can tighten it when the organisation is ready.

**Always protected, even with the option off:**

- anyone who is not an access administrator cannot create people, change roles or access, or touch the option;
- nobody acts on their own account (role, administration, second factor, deactivation, reactivation);
- one organisation cannot see or touch the people of another;
- whoever asks for a governance decision cannot approve it themselves;
- the second factor is mandatory for administrators, and a fresh sign-in is required for the most sensitive acts;
- every act goes into the hash-chained log with its author and the note "with immediate effect (strict access governance off)". Appointments to governance roles and deactivations of people who govern raise an urgent alert to top management, the CAIO, Compliance, the auditor and administrators; the platform also flags decisions taken by someone who has held the role only briefly, and role changes back and forth.

**What remains possible with the option off (residual risk):** an access administrator who wanted to abuse their power could, alone, create convenience accounts with governance roles, have them approve the decisions that need a second person, assign themselves roles, and remove real people. All of this **stays in the log and cannot be erased**, and the alerts reach the people who govern; but it is not prevented in advance. Whoever holds the database credentials sits above both modes: they can no longer switch the defences off without leaving a trace, but they can make an act appear under another person's name.

**What to do:** if you need to make sure that no single person can grant governance powers, **switch strict governance on** as soon as the organisation has at least two trusted people, and have someone who does not administer access read the log regularly. Details and evidence are in [`docs/sicurezza/06-verifica-owasp.md`](docs/sicurezza/06-verifica-owasp.md) (in Italian).

## Disclaimers

- The platform **helps to govern and document** the use of AI: it does not certify compliance and does not replace the judgement of the people responsible or the advice of a lawyer.
- Legal references (AI Act, GDPR and others) are given for information only, may be incomplete or out of date, and must be **checked with a lawyer**.
- Names of organisations, people, vendors and cases in the demo data only serve to show how it works. The assessments, incidents and outcomes shown are made up and do not describe real companies or products.

## Licence

[Apache License 2.0](LICENSE). You may use, modify and redistribute it, including inside an organisation, under the terms of the licence. Copyright 2026 Fabio Scialanga (see [`NOTICE`](NOTICE)).

## Author and contact

**Fabio Scialanga** · [github.com/fabioscialanga](https://github.com/fabioscialanga)

Contributions and reports: [`CONTRIBUTING.en.md`](CONTRIBUTING.en.md).
