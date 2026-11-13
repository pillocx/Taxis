FROM node:24-alpine
WORKDIR /app
COPY package.json server.mjs ./
COPY backend backend
COPY public public
COPY scripts/backup.mjs scripts/backup.mjs
RUN mkdir /data && chown node:node /data
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATABASE_PATH=/data/cerca.sqlite
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "server.mjs"]
