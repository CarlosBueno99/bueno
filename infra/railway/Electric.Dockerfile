FROM electricsql/electric:1.7.10@sha256:5758f72b40d2ea9c3ba676b0f6070dd5cd5552975c19b2b8f82206743f47164c
# Incoming shape requests reconnect the database after idle suspension.
ENV ELECTRIC_REPLICATION_IDLE_TIMEOUT=60s \
    ELECTRIC_MANUAL_TABLE_PUBLISHING=true \
    ELECTRIC_REPLICATION_STREAM_ID=bueno \
    ELECTRIC_INSECURE=false \
    ELECTRIC_USAGE_REPORTING=false \
    ELECTRIC_LISTEN_ON_IPV6=true \
    ELECTRIC_STORAGE_DIR=/var/lib/electric
