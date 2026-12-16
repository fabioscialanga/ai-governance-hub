/**
 * PROPOSTA M14 (dati finti): `GET /security-events?period=24h|7d|30d|90d&group=…` per la schermata «Sicurezza degli
 * accessi e delle regole». Il server non ha ancora la rotta: la forma è in `api/securityEvents.ts`. I tipi tecnici
 * (`technical.kind`) sono quelli che il backend scrive davvero oggi in `security_events` e `audit_events`.
 */
import { http, HttpResponse } from 'msw';
import { onReset } from './data';
import { requestUser } from './auth';
import { mockAuthState } from './auth';
import { mt, mtp } from './i18n';

const API = '*/api/v1';
const fail = (status: number, code: string, message: string) => HttpResponse.json({ error: { code, message, details: {} } }, { status });
const ALFA = '10000000-0000-4000-8000-000000000001';
const BETA = '10000000-0000-4000-8000-000000000002';
const H = 3600_000;
const PERIOD_MS: Record<string, number> = { '24h': 24 * H, '7d': 7 * 24 * H, '30d': 30 * 24 * H, '90d': 90 * 24 * H };

interface MockSecEvent {
  id: string;
  tenantId: string;
  group: 'access' | 'segregation' | 'roles' | 'credentials' | 'chain' | 'jobs';
  agoMs: number;
  spanMs: number;
  count: number;
  attention: boolean;
  sentence: string;
  meaning: string;
  todo: string;
  link: { label: string; href: string } | null;
  personName: string | null;
  kind: string;
  sourceIp: string | null;
  userAgent: string | null;
}

const seed = (): MockSecEvent[] => [
  {
    id: 'se-1', tenantId: ALFA, group: 'access', agoMs: 3 * H, spanMs: 12 * 60_000, count: 9, attention: true,
    sentence: mt('Nove tentativi di accesso non riusciti sull’account di Marco Rinaldi in 12 minuti, dallo stesso indirizzo.'),
    meaning: mt('Qualcuno ha provato più volte la password di Marco. Può essere lui che non la ricorda, oppure qualcuno che cerca di indovinarla: l’account è stato rallentato per qualche minuto.'),
    todo: mt('Chiedi a Marco se era lui. Se non era lui, mandagli un collegamento per una nuova password da «Utenti e accessi».'),
    link: { label: mt('Apri Utenti e accessi'), href: '/utenti' }, personName: 'Marco Rinaldi',
    kind: 'auth.login_failed', sourceIp: '203.0.113.47', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  },
  {
    id: 'se-2', tenantId: ALFA, group: 'access', agoMs: 26 * H, spanMs: 14 * 60_000, count: 21, attention: false,
    sentence: mt('Ventuno tentativi di accesso con indirizzi e-mail che non esistono, dallo stesso indirizzo di rete.'),
    meaning: mt('Qualcuno prova e-mail a caso: nessun account esiste con quegli indirizzi, quindi nessuno è entrato. La piattaforma rallenta chi insiste.'),
    todo: mt('Niente, se non si ripete. Se diventa frequente, avvisa chi gestisce la rete.'),
    link: null, personName: null,
    kind: 'auth.login_failed_unknown', sourceIp: '198.51.100.12', userAgent: 'python-requests/2.31',
  },
  {
    id: 'se-3', tenantId: ALFA, group: 'segregation', agoMs: 30 * H, spanMs: 0, count: 1, attention: false,
    sentence: mt('Giulia Moretti ha provato a verificare la chiusura di un’azione di cui è responsabile: la piattaforma l’ha impedito.'),
    meaning: mt('Chi esegue un’azione non può anche verificarla: serve un’altra persona. Il tentativo è stato respinto e non è cambiato niente.'),
    todo: mt('Niente: la verifica tocca alla persona indicata nell’azione. Se succede spesso, spiega a Giulia come funziona.'),
    link: { label: mt('Apri le azioni'), href: '/azioni' }, personName: 'Giulia Moretti',
    kind: 'security.segregation_denied', sourceIp: null, userAgent: null,
  },
  {
    id: 'se-4', tenantId: ALFA, group: 'roles', agoMs: 3 * 24 * H, spanMs: 0, count: 1, attention: false,
    sentence: mt('Franco Serra ha proposto di nominare Irene Galli CAIO; la proposta aspetta la conferma di una seconda persona.'),
    meaning: mt('Le nomine ai ruoli di governo valgono solo quando le conferma una seconda persona.'),
    todo: mt('Niente, se la nomina era attesa. Altrimenti guarda la proposta in «Utenti e accessi».'),
    link: { label: mt('Apri le proposte'), href: '/utenti#proposte' }, personName: 'Franco Serra',
    kind: 'auth.role_proposed', sourceIp: '192.0.2.10', userAgent: 'Mozilla/5.0 (Macintosh)',
  },
  {
    id: 'se-5', tenantId: ALFA, group: 'credentials', agoMs: 5 * 24 * H, spanMs: 0, count: 1, attention: false,
    sentence: mt('È stato chiesto di azzerare il secondo fattore di Laura Conti.'),
    meaning: mt('Senza secondo fattore si entra con la sola password: per chi governa serve la conferma di una seconda persona, e Laura ne è avvisata.'),
    todo: mt('Niente, se Laura aveva perso il telefono. Se non lo sapeva, la richiesta va annullata.'),
    link: { label: mt('Apri Utenti e accessi'), href: '/utenti' }, personName: 'Laura Conti',
    kind: 'auth.role_proposed', sourceIp: '192.0.2.10', userAgent: 'Mozilla/5.0 (Macintosh)',
  },
  {
    id: 'se-6', tenantId: ALFA, group: 'credentials', agoMs: 10 * 24 * H, spanMs: 0, count: 1, attention: false,
    sentence: mt('Davide Ruggiero ha cambiato la sua password.'),
    meaning: mt('Un cambio fatto dalla persona stessa, con la password di prima: le altre sue sessioni sono state chiuse.'),
    todo: mt('Niente.'),
    link: null, personName: 'Davide Ruggiero',
    kind: 'auth.password_changed', sourceIp: '192.0.2.33', userAgent: 'Mozilla/5.0 (iPhone)',
  },
  {
    id: 'se-7', tenantId: ALFA, group: 'chain', agoMs: 8 * H, spanMs: 0, count: 1, attention: false,
    sentence: mt('La verifica notturna del registro non alterabile è andata bene: nessuna voce è stata modificata.'),
    meaning: mt('Ogni notte la piattaforma ricontrolla le impronte del registro: se qualcuno avesse cambiato una voce, lo vedresti qui.'),
    todo: mt('Niente.'),
    link: { label: mt('Apri il registro non alterabile'), href: '/registro' }, personName: null,
    kind: 'event_chain_check.ok', sourceIp: null, userAgent: null,
  },
  {
    id: 'se-8', tenantId: ALFA, group: 'jobs', agoMs: 2 * 24 * H, spanMs: 0, count: 1, attention: false,
    sentence: mt('Il giro automatico ha saltato una scadenza per un dato anomalo; al giro dopo è andata a posto.'),
    meaning: mt('Ogni 5 minuti la piattaforma fa scattare scadenze e solleciti; un oggetto con un dato sbagliato viene saltato e gli altri proseguono.'),
    todo: mt('Niente: si è risolto da solo.'),
    link: { label: mt('Apri il giro automatico'), href: '/giro-automatico' }, personName: null,
    kind: 'job.item_failed', sourceIp: null, userAgent: null,
  },
  {
    id: 'se-b1', tenantId: BETA, group: 'access', agoMs: 2 * H, spanMs: 0, count: 1, attention: false,
    sentence: 'CANARY-BETA-SEC: accesso non riuscito in Beta.', meaning: '—', todo: '—', link: null, personName: null,
    kind: 'auth.login_failed', sourceIp: null, userAgent: null,
  },
];

export const securityDb = { events: seed() };
onReset.push(() => {
  securityDb.events = seed();
});

export const securityEventsHandlers = [
  http.get(`${API}/security-events`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Accesso richiesto'));
    const isAdmin = !!mockAuthState.account(u.id)?.roles.includes('admin');
    if (!['caio', 'security'].includes(u.role) && !isAdmin) return fail(403, 'FORBIDDEN', mt('Gli eventi di sicurezza li vedono il CAIO, Security e chi amministra gli accessi'));
    const url = new URL(request.url);
    const period = url.searchParams.get('period') ?? '7d';
    const group = url.searchParams.get('group');
    if (!(period in PERIOD_MS)) return fail(400, 'VALIDATION_ERROR', mt('Periodo non valido'));
    const now = Date.now();
    const inPeriod = securityDb.events.filter((e) => e.tenantId === u.tenantId && e.agoMs <= PERIOD_MS[period]);
    // 0.21.0: `counts` sempre con tutti e sei i gruppi; pagine da `limit` voci con `nextCursor`
    const counts: Record<string, number> = { access: 0, segregation: 0, roles: 0, credentials: 0, chain: 0, jobs: 0 };
    for (const e of inPeriod) counts[e.group] = (counts[e.group] ?? 0) + 1;
    const all = inPeriod.filter((e) => !group || e.group === group).sort((a, b) => a.agoMs - b.agoMs);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 50) || 50));
    const start = Number(url.searchParams.get('cursor') ?? 0) || 0;
    const shown = all.slice(start, start + limit);
    const att = inPeriod.filter((e) => e.attention);
    return HttpResponse.json({
      period, from: new Date(now - PERIOD_MS[period]).toISOString(), to: new Date(now).toISOString(), truncated: false,
      nextCursor: start + limit < all.length ? String(start + limit) : null,
      attention: att.length
        ? { count: att.length, heading: mtp('C’è una cosa da guardare adesso|Ci sono {count} cose da guardare adesso', att.length), sentence: att[0].sentence }
        : { count: 0, heading: mt('Niente da guardare adesso'), sentence: mt('Nel periodo scelto non c’è niente di insolito: gli eventi sotto sono normali attività.') },
      counts,
      retentionDays: 90,
      items: shown.map((e) => ({
        id: e.id, group: e.group, firstAt: new Date(now - e.agoMs - e.spanMs).toISOString(), lastAt: new Date(now - e.agoMs).toISOString(), count: e.count, attention: e.attention,
        sentence: e.sentence, meaning: e.meaning, todo: e.todo, link: e.link, personName: e.personName,
        technical: { kind: e.kind, source: e.id.startsWith('ck') ? 'event_chain_checks' : 'security_events', sourceIp: e.sourceIp, userAgent: e.userAgent, summary: null, detail: null },
      })),
    });
  }),
  // 0.21.0: solo il conteggio «da guardare adesso», anche per il vertice; niente nomi né frasi delle voci
  http.get(`${API}/security-events/attention`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Accesso richiesto'));
    const isAdmin = !!mockAuthState.account(u.id)?.roles.includes('admin');
    if (!['caio', 'security', 'board'].includes(u.role) && !isAdmin) return fail(403, 'FORBIDDEN', mt('Il riepilogo della sicurezza lo vedono il vertice, il CAIO, Security e chi amministra gli accessi'));
    const now = Date.now();
    const att = securityDb.events.filter((e) => e.tenantId === u.tenantId && e.agoMs <= PERIOD_MS['7d'] && e.attention);
    const counts: Record<string, number> = { access: 0, segregation: 0, roles: 0, credentials: 0, chain: 0, jobs: 0 };
    for (const e of att) counts[e.group] += 1;
    return HttpResponse.json({
      period: '7d', from: new Date(now - PERIOD_MS['7d']).toISOString(), to: new Date(now).toISOString(),
      attention: att.length
        ? { count: att.length, heading: mtp('C’è una cosa da guardare adesso|Ci sono {count} cose da guardare adesso', att.length), sentence: mt('Se ne occupano il CAIO e Security: i dettagli sugli accessi delle persone li vedono solo loro.') }
        : { count: 0, heading: mt('Niente da guardare adesso'), sentence: mt('Nel periodo non c’è niente di insolito negli accessi e nel registro.') },
      counts, truncated: false,
    });
  }),
];
