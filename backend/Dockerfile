# Immagine del backend per l'installazione con Docker (docker-compose.yml nella radice, docs/installazione.md).
# Si costruisce dalla RADICE del progetto, perché il backend legge anche docs/analisi/tassonomia.json:
#   docker compose build      (oppure: docker build -f backend/Dockerfile .)
# La stessa immagine serve al server (src/server.ts) e ai comandi di amministrazione (migrazioni, primo avvio,
# create-admin, verifica del registro). Nessun segreto dentro: tutto arriva dalle variabili d'ambiente.
FROM node:24-alpine

WORKDIR /app/backend

# Dipendenze: anche quelle di sviluppo, perché il codice TypeScript si esegue con tsx (come `npm start`)
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund && npm cache clean --force

COPY backend/tsconfig.json ./
COPY backend/src ./src
COPY backend/drizzle ./drizzle
COPY docs/analisi/tassonomia.json /app/docs/analisi/tassonomia.json

# Cartella dei file caricati (volume) e utente senza privilegi
RUN mkdir -p /data/storage && chown -R node:node /data/storage
ENV NODE_ENV=production \
    STORAGE_DIR=/data/storage
USER node

EXPOSE 4000
CMD ["node_modules/.bin/tsx", "src/server.ts"]
