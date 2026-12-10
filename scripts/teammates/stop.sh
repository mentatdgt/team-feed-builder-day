#!/bin/bash
# stop the simulated teammates. Options are passed on (see README.md).
exec node "$(cd "$(dirname "$0")" && pwd)/teammates.mjs" stop "$@"
