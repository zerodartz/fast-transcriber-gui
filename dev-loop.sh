#!/bin/bash
# Build helper for working on this project with Claude.
#
# Run it once in Terminal and leave the window open:
#     bash ~/Desktop/Claude-projects/ParakeetTranscriber/dev-loop.sh
#
# It waits for a request written to .dev/request and then runs exactly one of:
#     build  ->  swift build -c release      (compile only)
#     app    ->  bash ./build.sh             (compile, assemble the .app, open it)
# Output goes to .dev/build.log so the errors can be read and fixed.
# Press Ctrl-C, or close the window, to stop it.

cd "$(dirname "$0")" || exit 1
mkdir -p .dev
last=""
echo "Build helper is running in: $(pwd)"
echo "Leave this window open. Press Ctrl-C to stop."

while true; do
    if [ -f .dev/request ]; then
        req="$(cat .dev/request 2>/dev/null)"
        if [ -n "$req" ] && [ "$req" != "$last" ]; then
            last="$req"
            action="${req%% *}"
            echo "running $req" > .dev/status
            echo "$(date '+%H:%M:%S')  $req ..."
            {
                echo "=== request: $req ==="
                sw_vers 2>&1
                uname -m
                swift --version 2>&1
                xcode-select -p 2>&1
                echo "=== output ==="
                case "$action" in
                    build) swift build -c release 2>&1 ;;
                    app)   bash ./build.sh 2>&1 ;;
                    *)     echo "unknown request"; false ;;
                esac
                echo "=== exit code: $? ==="
            } > .dev/build.log 2>&1
            echo "done $req" > .dev/status
            echo "$(date '+%H:%M:%S')  finished: $(tail -n 1 .dev/build.log)"
        fi
    fi
    sleep 1
done
