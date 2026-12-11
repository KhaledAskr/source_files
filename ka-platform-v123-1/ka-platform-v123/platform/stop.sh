#!/bin/bash
# =====================================================================
# Knowledge Academy — Linux/Ubuntu Stop Script
# Stops the running platform (client + server).
# Usage:  bash stop.sh
# =====================================================================
cd "$(dirname "$0")"

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

PID_FILE=".ka-dev.pid"
LOG_FILE=".ka-dev.log"

echo ""
echo "===================================================="
echo "  Knowledge Academy — Stopping platform"
echo "===================================================="
echo ""

STOPPED_SOMETHING=0

# ---------- Stop via PID file ----------
if [ -f "$PID_FILE" ]; then
    PID=$(cat "$PID_FILE")
    if kill -0 "$PID" 2>/dev/null; then
        echo -e "${YELLOW}  Stopping dev process (PID $PID)...${NC}"
        # Kill the whole process group (negative PID)
        kill -- "-$PID" 2>/dev/null || true
        sleep 2
        # Force kill if still alive
        if kill -0 "$PID" 2>/dev/null; then
            echo -e "${YELLOW}  Force-killing...${NC}"
            kill -9 -- "-$PID" 2>/dev/null || true
        fi
        echo -e "${GREEN}  ✓ Dev process stopped${NC}"
        STOPPED_SOMETHING=1
    else
        echo -e "${YELLOW}  Process $PID not running (stale PID file)${NC}"
    fi
    rm -f "$PID_FILE"
else
    echo -e "  No PID file found."
fi

# ---------- Also kill anything on the dev ports ----------
for PORT in 5173 4000; do
    PORT_PIDS=$(lsof -ti :$PORT 2>/dev/null || true)
    if [ -n "$PORT_PIDS" ]; then
        echo -e "${YELLOW}  Killing processes on port $PORT...${NC}"
        echo "$PORT_PIDS" | xargs -r kill 2>/dev/null || true
        sleep 1
        echo "$PORT_PIDS" | xargs -r kill -9 2>/dev/null || true
        echo -e "${GREEN}  ✓ Port $PORT freed${NC}"
        STOPPED_SOMETHING=1
    fi
done

# Kill any node/vite processes launched from this project directory
PROJECT_DIR=$(pwd)
PIDS=$(pgrep -f "npm run dev" 2>/dev/null || true)
if [ -n "$PIDS" ]; then
    for P in $PIDS; do
        if [ -n "$(ls -l /proc/$P/cwd 2>/dev/null | grep "$PROJECT_DIR")" ]; then
            echo -e "${YELLOW}  Killing npm run dev (PID $P)...${NC}"
            kill -9 $P 2>/dev/null || true
            STOPPED_SOMETHING=1
        fi
    done
fi

# ---------- Result ----------
if [ $STOPPED_SOMETHING -eq 0 ]; then
    echo -e "${YELLOW}  Nothing was running.${NC}"
fi

echo ""
echo "===================================================="
echo -e "${GREEN}  ✅ Done${NC}"
echo "===================================================="
echo ""
