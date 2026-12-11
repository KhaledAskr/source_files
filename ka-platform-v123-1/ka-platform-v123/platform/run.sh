#!/bin/bash
# =====================================================================
# Knowledge Academy — Linux/Ubuntu Run Script
# Starts the platform (client + server) and opens the browser.
# Usage:  bash run.sh   (or:  chmod +x run.sh && ./run.sh)
# =====================================================================
cd "$(dirname "$0")"

# Colors
GREEN='\033[0;32m'
CYAN='\033[0;36m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

CLIENT_URL="http://localhost:5173"
SERVER_URL="http://localhost:4000"
PID_FILE=".ka-dev.pid"
LOG_FILE=".ka-dev.log"

echo ""
echo "===================================================="
echo "  Knowledge Academy — Starting platform"
echo "===================================================="
echo ""

# ---------- Check setup has been run ----------
if [ ! -d "node_modules" ] || [ ! -d "client/node_modules" ] || [ ! -d "server/node_modules" ]; then
    echo -e "${RED}  ✗ Dependencies not found.${NC}"
    echo -e "  Please run setup first:  ${CYAN}bash setup.sh${NC}"
    exit 1
fi

if [ ! -f "server/.env" ]; then
    echo -e "${RED}  ✗ server/.env not found.${NC}"
    echo -e "  Please run setup first:  ${CYAN}bash setup.sh${NC}"
    exit 1
fi

# ---------- Stop any previous instance ----------
if [ -f "$PID_FILE" ]; then
    OLD_PID=$(cat "$PID_FILE")
    if kill -0 "$OLD_PID" 2>/dev/null; then
        echo -e "${YELLOW}  Stopping previous instance (PID $OLD_PID)...${NC}"
        # Kill the process group (negative PID)
        kill -- "-$OLD_PID" 2>/dev/null || true
        sleep 2
        # Force kill if still alive
        kill -9 -- "-$OLD_PID" 2>/dev/null || true
    fi
    rm -f "$PID_FILE"
fi

# Also kill anything on ports 5173 and 4000
for PORT in 5173 4000; do
    PID=$(lsof -ti :$PORT 2>/dev/null || true)
    if [ -n "$PID" ]; then
        echo -e "${YELLOW}  Freeing port $PORT (PID $PID)...${NC}"
        kill -9 $PID 2>/dev/null || true
    fi
done

# ---------- Start the dev server ----------
echo -e "${CYAN}  Starting client + server...${NC}"
echo ""
echo "  Client:  $CLIENT_URL"
echo "  Server:  $SERVER_URL"
echo ""

# Start npm run dev in a new session, output to log file
nohup setsid npm run dev > "$LOG_FILE" 2>&1 &
DEV_PID=$!
echo $DEV_PID > "$PID_FILE"
echo -e "${GREEN}  ✓ Dev process started (PID $DEV_PID)${NC}"
echo "  Log file: $LOG_FILE"

# ---------- Wait for Vite to be ready ----------
echo ""
echo -e "${CYAN}  Waiting for Vite to be ready...${NC}"
MAX_WAIT=30
WAITED=0
while [ $WAITED -lt $MAX_WAIT ]; do
    if curl -s --max-time 1 "$CLIENT_URL" > /dev/null 2>&1; then
        echo -e "${GREEN}  ✓ Vite is ready (after ${WAITED}s)${NC}"
        break
    fi
    # Check if process is still alive
    if ! kill -0 $DEV_PID 2>/dev/null; then
        echo -e "${RED}  ✗ Dev process died. Check $LOG_FILE${NC}"
        tail -n 20 "$LOG_FILE"
        exit 1
    fi
    sleep 1
    WAITED=$((WAITED+1))
    echo "  ... waiting (${WAITED}s)"
done

if [ $WAITED -ge $MAX_WAIT ]; then
    echo -e "${YELLOW}  ⚠ Vite did not respond within ${MAX_WAIT}s — opening browser anyway.${NC}"
    echo "  Check log: $LOG_FILE"
fi

# ---------- Open browser ----------
echo ""
echo -e "${CYAN}  Opening browser at $CLIENT_URL ...${NC}"

# Try common Linux browsers in order
if command -v xdg-open &> /dev/null; then
    xdg-open "$CLIENT_URL" > /dev/null 2>&1 || true
elif command -v sensible-browser &> /dev/null; then
    sensible-browser "$CLIENT_URL" > /dev/null 2>&1 || true
elif command -v gio &> /dev/null; then
    gio open "$CLIENT_URL" > /dev/null 2>&1 || true
else
    echo -e "${YELLOW}  ⚠ Could not auto-open browser. Open manually: $CLIENT_URL${NC}"
fi

# ---------- Done ----------
echo ""
echo "===================================================="
echo -e "${GREEN}  ✅ PLATFORM IS RUNNING${NC}"
echo "===================================================="
echo ""
echo "  Client:  $CLIENT_URL"
echo "  Server:  $SERVER_URL"
echo ""
echo "  To stop:        ${CYAN}bash stop.sh${NC}"
echo "  To view logs:   ${CYAN}tail -f $LOG_FILE${NC}"
echo "  To run in background, this script already detaches."
echo ""
echo "  (You can close this terminal safely — the platform"
echo "   will keep running. Use stop.sh to stop it.)"
echo ""
