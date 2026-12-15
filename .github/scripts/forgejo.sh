#!/usr/bin/env bash
# Runs a Forgejo server in Docker for the `server_` tests in src-tauri/tests/forgejo.rs, at
# https://git.studio.test:3000: a name that doesn't say Forgejo, so ForgeGIT has to find out
# what the server runs. Its certificate comes from a test authority made here, and two people
# have access tokens: maya, who owns the repositories, and rosa, who reviews.
#
#   .github/scripts/forgejo.sh    (on Linux, with Docker and sudo)
#
# It adds the name to /etc/hosts and the authority to the system's certificates, which git
# and ForgeGIT both trust: it's meant for a throwaway computer, like GitHub's runners. The
# tests read the server and the tokens from FORGEGIT_FORGEJO_HOST, FORGEGIT_FORGEJO_TOKEN
# and FORGEGIT_FORGEJO_REVIEWER_TOKEN, written to $GITHUB_ENV (or printed, to export).
set -euo pipefail

host=git.studio.test
port=3000
# Forgejo's own image, of the version Codeberg runs.
image=data.forgejo.org/forgejo/forgejo:17.0.2@sha256:879f4f10a98e3e167b32cde5f7ae3af0163d50bfacf567559a27a0e95a95670c

retry() {
  for attempt in 1 2 3; do
    "$@" && return
    echo "::warning::$* failed (attempt $attempt of 3)."
    sleep 10
  done
  return 1
}

# The test authority, and the server's certificate from it (valid for two days), in a folder
# of its own that the server sees.
certs=$(mktemp -d)
mkdir "$certs/server"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 \
  -subj "/CN=ForgeGIT tests" -keyout "$certs/ca.key" -out "$certs/ca.crt" 2>/dev/null
openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -subj "/CN=$host" -keyout "$certs/server/server.key" -out "$certs/server.csr" 2>/dev/null
printf 'subjectAltName=DNS:%s\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n' "$host" >"$certs/server.ext"
openssl x509 -req -in "$certs/server.csr" -CA "$certs/ca.crt" -CAkey "$certs/ca.key" -CAcreateserial \
  -days 2 -extfile "$certs/server.ext" -out "$certs/server/server.crt" 2>/dev/null
openssl verify -CAfile "$certs/ca.crt" "$certs/server/server.crt"
# Forgejo reads them as its own user, inside the container.
chmod a+rx "$certs/server"
chmod a+r "$certs/server/server.crt" "$certs/server/server.key"

echo "127.0.0.1 $host" | sudo tee -a /etc/hosts >/dev/null
sudo cp "$certs/ca.crt" /usr/local/share/ca-certificates/forgegit-tests.crt
sudo update-ca-certificates >/dev/null

retry docker pull --quiet "$image"
docker run --detach --name forgejo --publish "$port:$port" --volume "$certs/server:/certs:ro" \
  --env FORGEJO__server__PROTOCOL=https \
  --env FORGEJO__server__DOMAIN="$host" \
  --env FORGEJO__server__HTTP_PORT="$port" \
  --env FORGEJO__server__ROOT_URL="https://$host:$port/" \
  --env FORGEJO__server__CERT_FILE=/certs/server.crt \
  --env FORGEJO__server__KEY_FILE=/certs/server.key \
  --env FORGEJO__server__DISABLE_SSH=true \
  --env FORGEJO__security__INSTALL_LOCK=true \
  --env FORGEJO__service__DISABLE_REGISTRATION=true \
  --env FORGEJO__database__DB_TYPE=sqlite3 \
  --env FORGEJO__repository__DEFAULT_BRANCH=main \
  --env FORGEJO__log__LEVEL=Warn \
  "$image" >/dev/null

for _ in $(seq 120); do
  curl --silent --fail "https://$host:$port/api/v1/version" >/dev/null && break
  sleep 1
done
if ! version=$(curl --silent --fail "https://$host:$port/api/v1/version"); then
  docker logs forgejo
  echo "::error::Forgejo didn't start."
  exit 1
fi
echo "Forgejo answers at https://$host:$port: $version"

# Forgejo's command line, as the user the server runs as.
forgejo() {
  docker exec --user 1000 forgejo forgejo "$@" --config /data/gitea/conf/app.ini
}
person() {
  forgejo admin user create --username "$1" --fullname "$2" --email "$1@studio.test" \
    --password "$(openssl rand -hex 16)" --must-change-password=false "${@:3}" >/dev/null
  forgejo admin user generate-access-token --username "$1" --token-name tests --scopes all --raw
}
maya=$(person maya "Maya Chen" --admin)
rosa=$(person rosa "Rosa Bell")

say() {
  if [ -n "${GITHUB_ENV:-}" ]; then
    echo "$1=$2" >>"$GITHUB_ENV"
  else
    echo "export $1=$2"
  fi
}
if [ -n "${GITHUB_ENV:-}" ]; then
  echo "::add-mask::$maya"
  echo "::add-mask::$rosa"
fi
say FORGEGIT_FORGEJO_HOST "$host:$port"
say FORGEGIT_FORGEJO_TOKEN "$maya"
say FORGEGIT_FORGEJO_REVIEWER_TOKEN "$rosa"
