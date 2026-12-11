# syntax=docker/dockerfile:1
# Build from the repository root:
#   docker build -f frontend/Dockerfile -t api-sentinel-frontend .

FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

RUN npm ci --workspace=@api-sentinel/frontend --include-workspace-root

COPY frontend ./frontend
RUN npm --workspace=@api-sentinel/frontend run build

FROM nginx:1.27-alpine AS runner
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/dist /usr/share/nginx/html

EXPOSE 80
