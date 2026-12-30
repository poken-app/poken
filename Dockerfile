FROM node:24-bookworm-slim

WORKDIR /app

# Dev deps included on purpose — tsx is the runtime (no compile step).
COPY package.json package-lock.json ./
RUN npm ci

COPY main.ts tsconfig.json ./
COPY api ./api/
COPY server ./server/
COPY public ./public/

ENV NODE_ENV=production
EXPOSE 8000

# node directly: npm and the tsx command would stay running beside the server, on a 512 MB instance.
# A semi-space of 1 MiB is what Node documents for a 512 MB machine; set, so that it does not depend on detection.
CMD ["node", "--max-semi-space-size=1", "--import", "tsx", "main.ts"]
