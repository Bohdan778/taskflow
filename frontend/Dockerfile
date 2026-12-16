# Frontend image (#233): builds the Vite app and serves it with nginx on
# port 8080, with index.html for every route of the app (nginx/nginx.conf).
# The files are in /srv/www, owned by root and read-only to nginx.
#
# The API URL is fixed at build time (Vite puts it into the bundle), so it is
# a build argument: the backend's address without /api/v1, as in
# frontend/.env. The build fails without it (vite.config.ts).
#
#   docker build --platform linux/amd64 --build-arg VITE_API_URL=https://example.com -t taskflow-frontend frontend
#   docker run -d -p 127.0.0.1:8080:8080 taskflow-frontend
#
# The build stage runs on the machine's own platform: its output is plain
# files, the same for any platform, so a linux/amd64 image builds fast on an
# ARM laptop too. Only the nginx stage is linux/amd64.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
# Dependencies first: this layer is reused until the lockfile changes.
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_API_URL
# vite.config.ts would suggest frontend/.env, which never reaches the image.
RUN test -n "$VITE_API_URL" || { echo "Pass --build-arg VITE_API_URL=<backend URL without /api/v1>" >&2; exit 1; }
RUN npm run build

FROM nginx:1.29-alpine
# Our nginx.conf replaces the image's and does not include conf.d, so the
# image's default site and sample pages stay unused. No RUN in this stage:
# it builds for linux/amd64 on an ARM machine without emulation.
COPY nginx/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /app/dist /srv/www
# The image's own unprivileged user (uid 101); port 8080 needs no root.
USER nginx
EXPOSE 8080
# busybox wget is in the image; any error or non-2xx answer fails the check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=2s --retries=3 \
    CMD ["wget", "--quiet", "--spider", "http://127.0.0.1:8080/"]
