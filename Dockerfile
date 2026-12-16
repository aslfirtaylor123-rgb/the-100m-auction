FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./
COPY public ./public
COPY games ./games
RUN rm -rf games/auction/test games/football-chain/test games/football-chain/tools/.wd-cache
ENV TRUST_PROXY=1
# Save games, scores and rooms on Railway's storage volume. Mount the volume at /data.
ENV DATA_DIR=/data/football-chain
ENV DATABASE_PATH=/data/auction.db
EXPOSE 3000
CMD ["node", "server.js"]
