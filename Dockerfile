FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --include=dev
COPY tsconfig.json ./
COPY src ./src
COPY public ./public
COPY fixtures ./fixtures
COPY scripts ./scripts
COPY demo ./demo
# Runtime state (ledger, receipts, rail status, signing secret) lives in /app/data: mount a volume there.
RUN mkdir -p /app/data
EXPOSE 4020
CMD ["npx", "tsx", "src/server.ts"]
