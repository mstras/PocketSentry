FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY server.js ./
COPY public ./public

ENV PORT=8080
ENV AUTH_TOKEN=changeme-secret-token

EXPOSE 8080

CMD ["node", "server.js"]
