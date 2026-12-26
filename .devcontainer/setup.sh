#!/usr/bin/env bash
set -eo pipefail

source "$NVM_DIR/nvm.sh"
version=$(tr -d '[:space:]' < .node-version)
nvm install "$version"
nvm alias default "$version"
nvm use "$version"

npm ci
node cad-kernel-build/verify-runtime.mjs
npm run build
