FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY data/positions-seed.csv data/sample-players.csv ./data/
COPY data/modes ./data/modes
# The SQLite file lives on a mounted volume at /data (a Railway volume, or the
# docker-compose named volume). No VOLUME line: Railway rejects it.
ENV DATABASE_PATH=/data/auction.db
ENV TRUST_PROXY=1
EXPOSE 3000
# Runs as root because hosted volumes (e.g. Railway) are mounted root-owned.
CMD ["node", "src/server.js"]
