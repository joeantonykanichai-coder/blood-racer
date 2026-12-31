#!/bin/sh
set -e
blood build . --target wasm32-unknown-unknown --emit cdylib -o web/racer.wasm
