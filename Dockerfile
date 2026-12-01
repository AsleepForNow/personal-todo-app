FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY vendor ./vendor
RUN pnpm install --frozen-lockfile
COPY index.html vite.config.mjs ./
COPY public ./public
COPY src ./src
RUN pnpm build && pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production INBOX_HOST=0.0.0.0 INBOX_PORT=4173 INBOX_DB_PATH=/app/data/inbox.sqlite
RUN install -d -m 0700 -o node -g node /app/data
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/vendor ./vendor
COPY --from=build /app/dist ./dist
COPY server ./server
USER node
EXPOSE 4173
CMD ["node", "server/index.mjs"]
