FROM node:24-alpine

WORKDIR /app
COPY package.json server.js ./
COPY public ./public

RUN mkdir -p /data && chown -R node:node /app /data
USER node

ENV NODE_ENV=production \
    PORT=3000 \
    DATABASE_PATH=/data/cardapio.db

EXPOSE 3000
# O volume em /data é fornecido pela hospedagem (Railway/Render) ou pelo docker-compose.
CMD ["node", "server.js"]
