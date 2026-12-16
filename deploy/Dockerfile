# The Koup app. Build it from the top folder: docker build -f deploy/Dockerfile -t koup-agents-app .
FROM docker:29-cli AS docker
FROM oven/bun:1.3.14-slim
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
COPY deploy/hermes-command /usr/local/bin/koup-hermes
WORKDIR /app
COPY koup-hermes-app/package.json koup-hermes-app/bun.lock koup-hermes-app/bunfig.toml ./
RUN bun install --frozen-lockfile --production
COPY koup-hermes-app/ ./
# All settings come from compose.yml. There is no secret in this image.
ENV NODE_ENV=production KOUP_HERMES_COMMAND=/usr/local/bin/koup-hermes
USER 1000:1000
EXPOSE 4500
HEALTHCHECK --interval=10s --timeout=5s --start-period=40s --retries=3 CMD bun -e "process.exit((await fetch('http://127.0.0.1:4500/api/health')).ok ? 0 : 1)"
CMD ["bun", "src/server.ts"]
