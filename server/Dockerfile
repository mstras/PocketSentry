FROM node:24-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY *.js ./
COPY public ./public

ENV PORT=8080
ENV DATA_DIR=/data
VOLUME /data

EXPOSE 8080

CMD ["node", "server.js"]
