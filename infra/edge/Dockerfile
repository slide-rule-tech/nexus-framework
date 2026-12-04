# Caddy with the Google Cloud DNS module, so it can get certificates for
# names that point at private (tailnet) addresses: the ACME DNS-01 challenge
# needs no inbound connection.
ARG CADDY_VERSION=2
FROM caddy:${CADDY_VERSION}-builder AS build
RUN xcaddy build --with github.com/caddy-dns/googleclouddns
FROM caddy:${CADDY_VERSION}-alpine
COPY --from=build /usr/bin/caddy /usr/bin/caddy
