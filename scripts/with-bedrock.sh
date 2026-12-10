#!/usr/bin/env bash
# Run a command with the Bedrock API key from a secrets file exported as AWS_BEARER_TOKEN_BEDROCK.
#
# Usage: scripts/with-bedrock.sh pi --model router/auto
#        scripts/with-bedrock.sh npm run test:sdk
#        source scripts/with-bedrock.sh            # export into the current shell
#
# BEDROCK_KEY_FILE picks the file (default ~/.secrets/bedrock-api-key); it holds KEY=<credential id>
# and SECRET=<Bedrock API key>. AWS_REGION defaults to us-east-2; set it if your key is scoped elsewhere.

_key_file="${BEDROCK_KEY_FILE:-$HOME/.secrets/bedrock-api-key}"
if [[ ! -r "$_key_file" ]]; then
  echo "with-bedrock: cannot read $_key_file" >&2
  return 1 2>/dev/null || exit 1
fi
AWS_BEARER_TOKEN_BEDROCK="$(sed -n 's/^SECRET=//p' "$_key_file")"
if [[ -z "$AWS_BEARER_TOKEN_BEDROCK" ]]; then
  echo "with-bedrock: no SECRET= line in $_key_file" >&2
  return 1 2>/dev/null || exit 1
fi
export AWS_BEARER_TOKEN_BEDROCK
export AWS_REGION="${AWS_REGION:-us-east-2}"
unset _key_file

if [[ "${BASH_SOURCE[0]}" == "$0" && $# -gt 0 ]]; then exec "$@"; fi
