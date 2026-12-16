# The hidden browser that takes pictures of artifacts. Build: docker build -t koup-browser:1 browser
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium-headless-shell ca-certificates fonts-noto-core fonts-noto-color-emoji && rm -rf /var/lib/apt/lists/*
USER 1000:1000
WORKDIR /tmp
ENV HOME=/tmp
# Koup talks to the browser over the container's own input and output, so it opens no port and shares no folder.
ENTRYPOINT ["sh", "-c", "exec chromium-headless-shell --no-sandbox --disable-gpu --disable-dev-shm-usage --hide-scrollbars --user-data-dir=/tmp/b --remote-debugging-pipe about:blank 3<&0 4>&1 </dev/null 1>&2"]
