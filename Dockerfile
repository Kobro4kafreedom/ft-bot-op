FROM node:22-bookworm-slim

WORKDIR /app

# The published amd64 RustDesk client and a private virtual X11 display.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       ca-certificates chromium curl dbus-x11 fonts-dejavu-core imagemagick \
       libayatana-appindicator3-1 libdrm2 libegl1 libgl1 libgl1-mesa-dri libgles2 \
       openbox tesseract-ocr tesseract-ocr-eng tesseract-ocr-rus \
       tini xauth xdotool xvfb \
    && curl --fail --location --retry 3 \
       https://github.com/rustdesk/rustdesk/releases/download/1.5.5/rustdesk-1.5.5-x86_64.deb \
       --output /tmp/rustdesk.deb \
    && echo '351ad84e10042e061170287ef5332c9fd8d2c8a41596441ea1fefbc452f4f26f  /tmp/rustdesk.deb' | sha256sum --check \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends /tmp/rustdesk.deb \
    && rm -f /tmp/rustdesk.deb \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* \
    && chown node:node /app

COPY deploy/start-rustdesk.sh /usr/local/bin/start-ft-bot
COPY deploy/rustdesk-network.toml /usr/local/share/ft-bot/rustdesk-network.toml
RUN chmod 755 /usr/local/bin/start-ft-bot

USER node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --chown=node:node . .

# BotHost mounts the state directory from its root-owned container volume.
# Keep the runtime UID used by the existing BotHost deployment.
USER root
ENV RUSTDESK_EXECUTABLE=/usr/bin/rustdesk \
    WEB_CHROME_PATH=/usr/bin/chromium \
    LIBGL_ALWAYS_SOFTWARE=1
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/usr/local/bin/start-ft-bot"]
CMD ["node", "index.js"]
