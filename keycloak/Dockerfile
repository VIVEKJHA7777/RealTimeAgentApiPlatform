# Keycloak for Render (Phase 9, task 9.1): the brand's login server for the BrandStore user-login tests.
# Same version, production mode, Postgres and realm file as keycloak/local.sh on the Mac (tested there first).
# Render: New → Web Service → this repo, Root Directory "keycloak", Runtime Docker, instance Free (512 MB).
# Environment variables to set in Render (values never in git): see keycloak/README.md.

# 1. Optimized build: build-time options are baked in, so start-up is faster and uses less memory.
FROM quay.io/keycloak/keycloak:26.8.2 AS builder
ENV KC_DB=postgres \
    KC_HEALTH_ENABLED=true \
    KC_METRICS_ENABLED=false \
    KC_HTTP_MANAGEMENT_HEALTH_ENABLED=false
RUN /opt/keycloak/bin/kc.sh build

# 2. The image Render runs.
FROM quay.io/keycloak/keycloak:26.8.2
COPY --from=builder /opt/keycloak/ /opt/keycloak/
# Imported on the FIRST start only (an existing realm is kept). Placeholders ${KC_…} come from Render's env.
COPY realm-brandstore.json /opt/keycloak/data/import/realm-brandstore.json
# Memory caps measured on the Mac (docs/phases/phase-09-user-login.md §9.1): metaspace needs ~157 MB
# (160 crashed), heap 160 MB held 768 logins in a minute; peak ≈ 500 MB of Render's 512.
ENV JAVA_OPTS_KC_HEAP="-Xms64m -Xmx160m -XX:MaxMetaspaceSize=192m -XX:ReservedCodeCacheSize=48m -Xss512k" \
    KC_HTTP_ENABLED=true \
    KC_HTTP_PORT=8080 \
    KC_PROXY_HEADERS=xforwarded \
    KC_CACHE=local
# KC_CACHE=local is a RUN-time option in Keycloak 26 (ignored at build): one server, no JGroups cluster
# (the cluster costs memory and opens ports 7800 / 57800 that Render's port scanner pokes).
# Render's TLS proxy forwards https → http :8080. /health/ready on :8080 (Render health check path).
EXPOSE 8080
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized", "--import-realm"]
