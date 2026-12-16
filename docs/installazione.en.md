# Installing AI Governance Hub

*Versione italiana: [installazione.md](installazione.md)*

This guide takes you from nothing to an organisation that is ready to work: installation with Docker, first account,
first people and first modules. No knowledge of the code is needed. The application itself is in Italian; commands
and options also accept English names.

> **Before you use it with real data.** The project has only had **internal** security reviews (see
> [`docs/sicurezza/`](sicurezza/)); it has **not** had an external, independent security test. **Do not use it with
> real data or in production** without your own security review, your own configuration and your own legal
> assessment. The installation described here is fine for trying it on your own machine with made-up data.
>
> **Status of this installation:** image build, start-up, first start and first sign-in with the second factor have
> been tried on a development machine. The hardening added after that test (read-only file systems, dropped
> capabilities, memory limits) and the migration check at start-up have only been checked dry (valid configuration).
> A from-scratch test on a clean machine has not been done yet. If something goes wrong, the "Common problems" section
> and an issue report help.

---

## 1. What you need

| What | Why | Notes |
|---|---|---|
| **Docker** with Docker Compose (version 2) | runs the database, the server and the web pages | Windows and macOS: Docker Desktop. Linux: Docker Engine with the `compose` plugin |
| **Node.js 20 or later** | only for the script that generates the keys (`scripts/setup-env.mjs`) | no other packages needed |
| About **3 GB of free memory** during the first build | building the images installs the dependencies | less afterwards |
| A **recent browser** (Chrome, Edge or Firefox) | to use the application | see "Common problems" for Safari |
| An **authenticator app** on your phone (any TOTP app) | the second factor is mandatory for administrators and governance roles | |

Ports used on your machine: only **8480** (the web pages), bound to `127.0.0.1`, i.e. reachable only from this
machine. The database and the server are not reachable from outside. If 8480 is taken, change it in step 3.

---

## 2. Quick installation with Docker

1. **Download the project** (`git clone https://github.com/fabioscialanga/ai-governance-hub.git`, or download the zip archive and extract it).
2. **Open a terminal in the project folder** (the one containing `docker-compose.yml`).
3. **Generate the secret keys**:

   ```bash
   node scripts/setup-env.mjs
   ```

   It creates the `.env` file with **random** database passwords, second-factor key and encryption key for the secrets
   saved from the platform (`OUTBOUND_ENCRYPTION_KEY`). It does not print them and
   never overwrites an existing `.env`. Options: `--port 8481` for another port,
   `--url https://governance.example` for a server reachable by others (see section 8).

   **Keep a safe copy of the `.env` file**: without its keys the database and the stored second factors can no longer
   be read.
4. **Start everything**:

   ```bash
   docker compose up -d --build
   ```

   The first time takes several minutes (the images are built). The command starts the database, applies the
   migrations (automatically **only** the first time, on the empty database: on upgrades you run them by hand,
   section 7), then starts the server and finally the web pages.
5. **Check that everything is running**:

   ```bash
   docker compose ps
   ```

   `aigh-db`, `aigh-backend` and `aigh-web` must be `running (healthy)`; the `admin` service shows as exited (exit
   0): that is normal, it only checked (and the first time applied) the migrations. Open **http://localhost:8480**: you see the sign-in page. You do
   not have an account yet: you create it in the next step.

---

## 3. First start and first account

Whoever installs is the **system administrator** (in the application this role is called «Amministratore degli
accessi», access administrator: it manages people and access, it takes no governance decisions). The CAIO and the
other roles are created later, from the application. (The application's screens are in Italian.)

6. **Create the organisation and your account**:

   ```bash
   docker compose run --rm admin npm run setup
   ```

   The command asks four questions (in Italian):

   - **name of the organisation**;
   - **your full name** and **your e-mail**: you become the system administrator;
   - **how many AI uses** you expect the organisation to have: an estimate is fine, it only measures how complete the
     register is. If you do not know, press Enter: it is set to **10**, marked as "default value, to be reviewed".
     *Today this number cannot yet be changed from the application* (this is a reported gap).

   The **Wizard** (the guided path that frames a project against the AI Act) is switched on automatically; the CAIO
   switches on the other modules later.

   At the end the command prints your **invitation link**. It is shown **only once** and is not saved anywhere (the
   database only keeps its hash): copy it straight away. It is valid for 72 hours.

   Without questions (for example in a script):

   ```bash
   docker compose run --rm admin npm run setup -- --org "Example Ltd" --name "Ada Example" \
     --email ada@example.example --yes
   ```

   Other options (`--help` for the list): `--expected-systems <number>`, `--modules <list>`, and
   `--board-name`/`--board-email` to also create the first board member from the console. Their link is printed on
   the same terminal as yours: **hand it over in person and do not use it yourself**. A board member created this way
   is **not** an access administrator and, since both links went through the same hands, with double confirmation
   switched on (section 4) they do not count as a second person for your requests for 12 months (nor you for theirs):
   double confirmation needs other people created from the application.

   Running the command again is safe: if the organisation already exists with an administrator, it says so and
   changes nothing. Always use `--rm`: the command's container is deleted together with its output.

Sending e-mail is off at the start: the links for the people you add are shown to you in the application and you hand
them over yourself. **E-mail notifications** can be switched on later from the application (section 4, «Administrator
settings»): from then on invitations and password resets go out by e-mail too.

---

## 4. What next? From the first person to a working organisation

### What to do, in order

7. **Open the link in the browser.**
8. **Choose a password** (at least 12 characters, not a common password) and **turn on the second factor**: scan the
   QR code with the authenticator app and type the 6-digit code. Keep the **recovery codes** you are shown.
9. **Create the other people from the application**, the CAIO included: page **Utenti e accessi** (Users and access).
   Roles and access take effect immediately; you receive the invitation link and hand it over (or it is e-mailed, if
   mail is configured).

### Roles in two lines

| Role | What it does |
|---|---|
| System administrator («Amministratore degli accessi») | creates people and assigns roles; does not decide on governance |
| CAIO (Chief AI Officer) | switches modules on, decides on risks, coordinates |
| Compliance | confirms AI Act classifications, reviews evidence, acts as second person on many decisions |
| Board | receives reports, decides when no CAIO can; with double confirmation on, confirms appointments |
| System owner, Security, Procurement, HR | work on AI uses, evidence, suppliers, people |
| Auditor | carries out independent reviews |

### Double confirmation of access: an option, off at the start

By default the administrator creates people and assigns roles (CAIO, Compliance, board and auditor included) with
**immediate effect**, as in any application. Every act stays in the audit log and, when someone receives a governance
role or administration, the other administrators and governance roles are notified. Always kept: second factor,
nobody acts on their own account, at least one active administrator, segregation of duties in governance decisions.

Once the organisation has at least two trusted people you can turn on, in **Utenti e accessi**, **strict access
governance**: from then on appointments to governance roles, administration and the credentials of governance people
need a second person's confirmation. It turns on with one click; turning it off again needs a second person (or a
72-hour wait if nobody can confirm).

Full rules (Italian): [`docs/sicurezza/09-chi-da-potere-a-chi.md`](sicurezza/09-chi-da-potere-a-chi.md).

### Then start working

1. Once the CAIO has signed in, they open **Presidi attivi** (Active modules) and switch on what is needed. Relevant
   changes, incidents, suppliers and board reporting switch on immediately; **human oversight, independent reviews
   and unauthorised uses** need a second person's confirmation (Compliance gets it among their tasks).
2. A system owner, Compliance or the CAIO opens the **Wizard** and describes the first project, or registers the first
   AI use under **Impieghi AI**. Compliance confirms the proposed classification.

### Good to know

- **DPO**: designating the data protection officer (needed for some people-related features) is decided by the board
  or by a CAIO not linked to the proposer.
- **Scope**: the expected number of AI uses given at first start (or the default 10) is later changed by the CAIO or
  the board from the application, with a rationale kept in the audit log.
- **Administrator settings** (only you and the other system administrators see and change them; both optional, they
  appear in «First steps»):
  - **Wizard assistant** — optional and paid: without a key the Wizard works in guided form. To switch it on open
    **Configuration › Wizard assistant** and paste the model provider's key (it usually starts with `sk-ant-`). The
    key stays encrypted on the server: once saved nobody can read it back, not even you; you can only replace or remove
    it. Costs: paid by the key's account; the platform has spending caps per session, per person and per day, which the
    CAIO can lower. What leaves the platform: the text people write in the Wizard, with e-mail addresses, codes and long
    numbers masked before sending, goes to the model provider.
  - **Outgoing mail** — open **Configuration › Outgoing mail**, enter server, port (usually 587 with «starttls» or 465
    with «tls»), user, password and sender, save and press **Test**: a message arrives at your address. E-mail
    notifications to people then leave from there (each person chooses which ones in «My access»). Invitations and
    password resets leave from there too, and «forgot password» sends the link by itself. The exception is double
    confirmation switched on: there they are still handed over by you, because whoever chooses the mail server could
    read them. If you change or remove the mail settings, links not yet sent must be created again. The mail server must have a public address; for an internal server the
    machine's operator must list its name in `MAIL_TENANT_PRIVATE_HOSTS`.
  - Alternatively, for the whole server, the assistant key can still go in the `.env` file
    (`ANTHROPIC_API_KEY=<your-key>`, then `docker compose up -d`): it applies to organisations without their own key.
  - If the administration area says the encryption key is missing, see section 7 (installations made before this
    version).

---

## 5. Everyday use

| What | Command |
|---|---|
| Stop (data is kept) | `docker compose stop` |
| Start again | `docker compose start` |
| See server messages | `docker compose logs --tail 100 backend` |
| Verify the audit-log hash chain | `docker compose run --rm admin npm run audit:verify -- --tenant all` (exit 0 = intact, 2 = broken, 1 = error) |

`docker compose down` removes the containers but **not** the data. **Do not use `docker compose down -v`**: it
deletes the volumes, i.e. the database and uploaded files.

---

## 6. Backup

Data lives in two volumes: `aigh-dbdata` (database) and `aigh-uploads` (uploaded files). Plus the `.env` file.

```bash
# 1. database (pg_dump custom format), then copied into the current folder
docker compose exec db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -U agh_owner -Fc -f /tmp/agh.dump agh'
docker compose cp db:/tmp/agh.dump ./backup-agh.dump
docker compose exec db rm /tmp/agh.dump

# 2. uploaded files
docker compose cp backend:/data/storage ./backup-files
```

Then store `backup-agh.dump`, the `backup-files` folder and a copy of `.env` somewhere other than this machine. The
commands work the same on Windows (PowerShell), macOS and Linux.

---

## 7. Upgrading to a new version

Database migrations run automatically **only the first time** (empty database). On a database already in use they
never run by themselves: if the new version has some, the `admin` service stops with a message listing them and the
server does not start until you apply them yourself, after the backup.

1. **Backup** (section 6). Do not skip it.
2. Get the new version (`git pull`, or extract the new archive over the folder **keeping your `.env`**).
3. Read the release notes, in case there are extra steps (for example a data conversion).
   **Installations made before 0.34.0**: to save the assistant key and the outgoing mail from the administration area
   the `.env` needs the encryption key. Add it like this, in the project folder (it prints nothing and does not touch
   the other lines):

   ```bash
   node -e "const f='.env',fs=require('fs');if(/^OUTBOUND_ENCRYPTION_KEY=./m.test(fs.readFileSync(f,'utf8')))process.exit(0);fs.appendFileSync(f,'\nOUTBOUND_ENCRYPTION_KEY='+require('crypto').randomBytes(32).toString('hex')+'\n')"
   ```

   Keep it with the other keys: if it is lost, just re-enter the assistant key and the mail password.
4. Rebuild the images and try to start:

   ```bash
   docker compose up -d --build
   ```

   If there are new migrations, `docker compose logs admin` shows «questa versione ha N migrazioni da applicare» and
   the list: this is intended.
5. **Apply the migrations** (only after the backup in step 1) and restart:

   ```bash
   docker compose run --rm admin npm run db:migrate
   docker compose up -d
   ```

6. Check with `docker compose ps` that everything is `healthy` and verify the audit log:
   `docker compose run --rm admin npm run audit:verify -- --tenant all`. If `db:migrate` ends with an error, do not
   insist before understanding why: read the message and, if needed, roll back as below.

**Rolling back** (with the previous version of the code and the backup from step 1):

```bash
docker compose stop backend web
docker compose cp ./backup-agh.dump db:/tmp/agh.dump
docker compose exec db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_restore -U agh_owner -d agh --clean --if-exists /tmp/agh.dump'
docker compose up -d
```

---

## 8. A server reachable by others

As it is, the installation only answers on `http://localhost`. To let other people use it:

1. put an **HTTPS proxy** in front (Caddy, nginx, your organisation's load balancer) forwarding to
   `http://127.0.0.1:8480` and adding `Strict-Transport-Security`;
2. generate the `.env` with the real address: `node scripts/setup-env.mjs --url https://governance.example`
   (or change `AGH_PUBLIC_URL` in an existing `.env` and restart);
3. keep `AGH_WEB_BIND=127.0.0.1` if the proxy runs on the same machine.

With a proxy in front, every request reaches the server with the proxy's address: per-address limits (sign-in
attempts) apply to everybody together. That is cautious, but worth knowing. The other production settings (e-mail,
limits, trusted proxies) are described in [`backend/README.md`](../backend/README.md) (Italian); add them to the
`backend` service with a `docker-compose.override.yml` file, never putting the database owner's credentials into the
`backend` service.

---

## 9. Recovering a locked-out administrator

Forgotten password, lost second-factor phone, locked account: through the API nobody can unlock themselves. Whoever
runs the server does it, with the database owner's credentials:

```bash
docker compose run --rm admin npm run auth:create-admin -- --tenant "Exact organisation name" \
  --email ada@example.example
# lost phone: add --reset-mfa (clears the second factor)
```

The command re-enables the account, closes its sessions, revokes remembered devices, cancels open links and prints a
new link **once**. Everything is recorded in the audit log (`auth.admin_bootstrapped`, with who ran it and from which
machine).

---

## 10. Common problems

| Problem | What to do |
|---|---|
| `required variable AGH_DB_OWNER_PASSWORD is missing a value` | the `.env` is missing: run `node scripts/setup-env.mjs` in the project folder |
| `Il file … .env esiste già: non lo sovrascrivo` (the file already exists) | intended. If it is a new installation and you want to start over, move the old `.env` yourself (it holds the passwords of the database already created) |
| `port is already allocated` on 8480 | change `AGH_WEB_PORT` **and** the port in `AGH_PUBLIC_URL` in `.env`, then `docker compose up -d` |
| `Pool overlaps with other one on this address space` | the containers' internal network (default `10.213.77.0/24`) clashes with another Docker network or one of your machine. In `.env` pick another free private network and an address inside it for the web pages, for example `AGH_SUBNET=10.213.78.0/24` and `AGH_WEB_IP=10.213.78.10` (avoid `172.17`–`172.31` and `192.168.x`, which Docker assigns by itself), then `docker compose down` and `docker compose up -d`. The data stay |
| `docker compose logs admin` says «questa versione ha N migrazioni da applicare» | it is an upgrade: follow section 7 (backup, then `docker compose run --rm admin npm run db:migrate`) |
| `aigh-backend` never becomes `healthy` | `docker compose logs backend`: at start-up the server checks every production setting and says which one is wrong |
| You are not kept signed in (always back to the sign-in page) | cookies are "secure": on `http://localhost` they work with Chrome, Edge and Firefox. Safari may refuse them: use another browser or HTTPS (section 8) |
| `Credenziali del database non ammesse` (database credentials not allowed) | run the command through the `admin` service (`docker compose run --rm admin …`), not `backend` |
| The invitation link expired or got lost | generate a new one with the command in section 9 |
| You changed the passwords in `.env` after the first start | the database keeps the old ones: put the old ones back. Database passwords are only read when the volume is created |
| `docker compose up --build` stops with `UNABLE_TO_VERIFY_LEAF_SIGNATURE` or `self-signed certificate` | an antivirus or a corporate proxy intercepts encrypted connections and Docker does not recognise its certificate: pause the antivirus HTTPS scanning while building, or build from a network without interception |
| Mail test: «the protected connection failed» from a personal computer | often the antivirus intercepts outgoing mail on ports 587 and 465: use port 2525 if your provider offers it (with STARTTLS), or exclude outgoing mail from scanning. It does not happen on a server without an intercepting antivirus |
| Mail test: «the server did not accept the username or the password» but the details are right | some providers (for example Brevo) accept logins only from authorised IP addresses: add the server's address to the allowed ones in the provider's panel. Also check that you used the SMTP key (not the API key) and the SMTP login (not your e-mail) |
| I changed port or server in outgoing mail and saving is refused | when you change server, port or username the password must be entered again: this is deliberate, so a saved password cannot be sent to another server. The test always uses the saved settings: save first, then test |
| You just want to see what it looks like, without installing anything | frontend-only demo mode: [README](../README.en.md), "Quickest way" |

---

## For developers

The development installation (development database on port 5433, demo data, auto-reloading server) is still the one
in the [README](../README.en.md#full-application-backend--database--frontend). First start also works there, from
`backend/`:

```bash
npm run setup               # empty organisation and first administrator (DATABASE_ADMIN_URL from .env)
npm run setup -- --demo     # development only: WIPES the database and loads the made-up data
```

`--demo` only runs with `NODE_ENV=development` or `test`, and on a database that holds data it asks you to type
`AZZERA <database name>`. Tests of the command: `npm run test:setup` (own database, see
`backend/test-setup/setup.test.ts`).
