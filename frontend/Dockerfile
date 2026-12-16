# Immagine del frontend per l'installazione con Docker (docker-compose.yml nella radice, docs/installazione.md).
# Si costruisce dalla RADICE del progetto (stesso contesto del backend):
#   docker compose build      (oppure: docker build -f frontend/Dockerfile .)
# Fase 1: build statica con Vite (API vera, nessun dato finto: i file .env non entrano nel contesto).
# Fase 2: nginx serve la build e inoltra /api al backend (frontend/nginx.conf).
FROM node:24-alpine AS build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM nginx:1.27-alpine
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/dist /usr/share/nginx/html
EXPOSE 80
