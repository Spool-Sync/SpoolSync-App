FROM node:26-alpine AS base
WORKDIR /app

# Install dependencies
FROM base AS deps
COPY package*.json ./
RUN npm ci --omit=dev

# Build stage (generate Prisma client)
FROM base AS builder
RUN apk add --no-cache openssl
COPY package*.json ./
RUN npm ci
COPY . .
RUN npx prisma generate

# Production stage
FROM base AS runner
ENV NODE_ENV=production
ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION}

RUN apk add --no-cache openssl ffmpeg

COPY --from=deps /app/node_modules ./node_modules
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY . .

EXPOSE 3000

# Schema changes only through committed migrations; src/cli/migrate.js also
# baselines databases that were created with `prisma db push`.
CMD ["sh", "-c", "node src/cli/migrate.js && node src/index.js"]
