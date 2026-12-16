# AI Governance Hub — frontend

Applicazione React (Vite) che parla con il backend sotto `/api/v1`.

- `npm run dev` — sviluppo contro il backend vero (proxy verso `http://127.0.0.1:3000`).
- `npm run dev:mock` — sviluppo senza backend: le API sono servite dai dati finti (MSW, `src/mocks`).
- `npm run build` — build di produzione in `dist/`. `npm test` — test (Vitest).

Nessuna risorsa viene da altre origini: i caratteri (Inter e Space Grotesk, licenza SIL OFL 1.1) sono in
`src/assets/fonts/`, con il testo della licenza accanto ai file.

## Aspetto: nuovo (viola) o classico (verde-blu)

L'applicazione ha due aspetti: **Nuovo** (viola, con Leo e Sofi; è il predefinito) e **Classico** (il verde-blu di prima,
rimasto identico). Ognuno può cambiarlo dal menu «⋯» in fondo al menu laterale, voce «Aspetto: Nuovo / Classico»; la
scelta si ricorda nel browser (`localStorage`, chiave `agh.theme`). Dallo stesso menu si fermano le animazioni
(`agh.motion`); l'impostazione del sistema «riduci movimento» vale sempre.

**Tornare al classico per tutti, in un passo:** prima della build impostare

```
VITE_THEME=classico
```

(per esempio `VITE_THEME=classico npm run build`, oppure una riga in `.env.production`). Chi non ha mai scelto vede il
classico; chi ha scelto «Nuovo» dal menu lo ritrova finché non cambia, perché la scelta personale vince sul predefinito.
Per riportare tutti al classico senza eccezioni basta, in più, cancellare la chiave `agh.theme` dal browser (o
sceglierlo dal menu «⋯»).

Come è fatto: l'aspetto sta in `<html data-theme="viola|classico">` (`src/theme.ts`). Gli stili del nuovo aspetto sono
in `src/styles/theme-viola/*.css` e valgono solo con `data-theme="viola"`; quelli di prima non sono stati toccati. Le
poche differenze di impianto (barra in alto, «Tutti i presidi» a schede, Dashboard, Wizard, ingresso) sono varianti
JSX scelte con `useTheme()`, sugli stessi dati. Una copia del layout di prima è in
`_archivio/layout-verde-blu-2026-12-12.zip`.

## Intestazioni di sicurezza in produzione

`index.html` contiene già una Content Security Policy nel `<meta>`, ma il `<meta>` non basta: non può dire
`frame-ancestors` e arriva solo dopo che il browser ha iniziato a leggere la pagina. Il server che ospita `dist/`
(nginx, Caddy o il proxy davanti) deve mandare queste intestazioni **su ogni risposta del frontend**. Se il `<meta>`
e l'intestazione convivono, il browser applica entrambe e vince la regola più stretta: nei build il CSS è tutto in
file, quindi l'intestazione non ammette stili inline.

| Intestazione | Valore | Perché |
|---|---|---|
| `Content-Security-Policy` | vedi sotto | solo risorse di questa origine, niente script inline, niente incorniciamento |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | solo HTTPS per un anno (aggiungere `preload` solo dopo averci pensato: è difficile da togliere) |
| `X-Content-Type-Options` | `nosniff` | il browser non indovina il tipo dei file |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | gli indirizzi interni non escono verso altri siti |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()` | l'applicazione non usa questi accessi: restano spenti |
| `X-Frame-Options` | `DENY` | per i browser vecchi che non leggono `frame-ancestors` |
| `Cross-Origin-Opener-Policy` | `same-origin` | la pagina non condivide la finestra con siti aperti da lei |

CSP completa (una riga):

```
default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests
```

Presuppone che le API stiano sulla **stessa origine** (`/api/v1` inoltrato dal proxy al backend). Se il backend
è su un altro dominio, aggiungere quel dominio a `connect-src` (e solo quello). `worker-src 'self'` serve solo ai
build dimostrativi con i dati finti (service worker di MSW); senza, si può togliere.

### nginx

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name governance.example.it;
    root /srv/ai-governance-hub/dist;

    # «always»: anche sulle risposte di errore. Ripetere le righe in ogni location che usa add_header.
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests" always;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" always;
    add_header X-Frame-Options "DENY" always;
    add_header Cross-Origin-Opener-Policy "same-origin" always;

    location /api/ {
        proxy_pass http://127.0.0.1:3000;   # il backend manda già le sue intestazioni
    }
    location /assets/ {
        # file con l'impronta nel nome: si possono tenere a lungo
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        add_header X-Content-Type-Options "nosniff" always;
        try_files $uri =404;
    }
    location / {
        try_files $uri /index.html;          # le pagine dell'applicazione
    }
}
```

### Caddy

```caddy
governance.example.it {
    root * /srv/ai-governance-hub/dist
    header {
        Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests"
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options "nosniff"
        Referrer-Policy "strict-origin-when-cross-origin"
        Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()"
        X-Frame-Options "DENY"
        Cross-Origin-Opener-Policy "same-origin"
        -Server
    }
    reverse_proxy /api/* 127.0.0.1:3000
    try_files {path} /index.html
    file_server
}
```

Controllo dopo il rilascio: `curl -sI https://governance.example.it/ | grep -iE 'content-security|strict-transport|nosniff|referrer|permissions|frame'`
e, nel browser, la console senza messaggi «Content Security Policy».
