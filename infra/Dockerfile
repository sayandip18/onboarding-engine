# One image for api, worker, migrate and admin (dev server). Deps are installed inside the image
# so native modules (Temporal core bridge) match Linux, not the Windows host.
FROM node:24-slim
RUN npm install -g npm@10.9.7
WORKDIR /app
COPY package.json package-lock.json .npmrc* ./
COPY packages/shared/package.json packages/shared/
COPY db/package.json db/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build -w @onboarding/shared && npm run build -w api && npm run build -w @onboarding/worker
