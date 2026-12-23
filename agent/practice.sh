# Serve an invented store. Its token is as made up as its stock.
set -eu
umask 007 # Lets an agent's group use its connection.
practice-store --writable >/tmp/url &
until [ -s /tmp/url ]; do sleep 0.1; done
echo practice-token >/tmp/token
exec dipper serve --shop "$(cat /tmp/url)" --collection gid://shopify/Collection/1001 \
    --records /records --agents /agents --allow-removals </tmp/token
