# Plain Caddy -- no custom build, no ACME DNS plugin. The origin's cert is issued
# CORE-side (CADS-Tunnel's scripts/authorize-pipeline.sh, deSEC DNS-01) and mounted
# in as static files; Caddy here only ever reads fullchain.pem/privkey.pem -- it
# never holds the deSEC zone-wide token. Same convention as the other CADS-Tunnel
# demos (help-site, flappy-demo, cookbook-demo, CADS-auction-demo, CADS-a2a-demo).
#
# Serves the static demo page (index.html/app.js/pkg -- built by build-wasm.sh
# BEFORE this image is built) and reverse-proxies /ws/channel to the edge's
# dedicated browser channel listener (ws_channel.rs) -- no backend bridge process
# of its own, unlike the other demos: this one has nothing to compute server-side.
FROM caddy:2
COPY index.html /srv/index.html
COPY app.js /srv/app.js
COPY call-protocol.js /srv/call-protocol.js
COPY ui-dom.js /srv/ui-dom.js
COPY identity.js /srv/identity.js
COPY pairing.js /srv/pairing.js
COPY call-transport-shared.js /srv/call-transport-shared.js
COPY sync.js /srv/sync.js
COPY access-requests.js /srv/access-requests.js
COPY messenger-ui.js /srv/messenger-ui.js
COPY contacts.js /srv/contacts.js
COPY chat-glue.js /srv/chat-glue.js
COPY dialer.js /srv/dialer.js
COPY camera.js /srv/camera.js
COPY video-filters.js /srv/video-filters.js
COPY filters /srv/filters
COPY call-session.js /srv/call-session.js
COPY call-controls.js /srv/call-controls.js
COPY call-channel.js /srv/call-channel.js
COPY call-webrtc.js /srv/call-webrtc.js
COPY call-health.js /srv/call-health.js
COPY missed-calls.js /srv/missed-calls.js
COPY reports.js /srv/reports.js
COPY ice-watchdog.js /srv/ice-watchdog.js
COPY practice-mode.js /srv/practice-mode.js
COPY native-app.js /srv/native-app.js
COPY mailbox.js /srv/mailbox.js
COPY stickers.js /srv/stickers.js
COPY chat-camera.js /srv/chat-camera.js
COPY kid-post.js /srv/kid-post.js
COPY navigation.js /srv/navigation.js
COPY touch.js /srv/touch.js
COPY kid.js /srv/kid.js
COPY kid-store.js /srv/kid-store.js
COPY kid.css /srv/kid.css
COPY devices.js /srv/devices.js
COPY app-login.html /srv/app-login.html
COPY app-login.js /srv/app-login.js
COPY chatStore.js /srv/chatStore.js
COPY request-access.html /srv/request-access.html
COPY request-access.js /srv/request-access.js
# Live-Rahmen fuer My Daily Idea (erzeugt in CADS-agent-marketplace apps/mdi, siehe Kopfkommentar der Datei)
COPY play-frame.html /srv/play-frame.html
COPY theme.js /srv/theme.js
COPY theme-daily.css /srv/theme-daily.css
COPY fonts /srv/fonts
COPY pkg /srv/pkg
# Vendored (not built) -- see the README.md in each folder of vendor/ for provenance/license/
# pin. Optional video-filter feature, lazy-loaded only when a user enables it.
COPY vendor /srv/vendor
