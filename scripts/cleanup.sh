#!/bin/bash

echo "🧹 GeoGebra MCP Tool Cleanup Script"
echo "===================================="
echo ""

# Kill all gebrai related processes
echo "1. Killing all gebrai processes..."
KILLED=$(pkill -9 -f "gebrai/dist" 2>/dev/null && echo "done" || echo "none found")
echo "   $KILLED"

# Remove lock file
echo ""
echo "2. Removing lock file..."
rm -f ~/.gebrai/server.lock 2>/dev/null && echo "   done" || echo "   no lock file"

# Check port 3006
echo ""
echo "3. Checking port 3006..."
PORT_PROCESS=$(lsof -ti :3006 2>/dev/null)
if [ -n "$PORT_PROCESS" ]; then
    echo "   Found process $PORT_PROCESS on port 3006, killing..."
    kill -9 $PORT_PROCESS 2>/dev/null
    echo "   done"
else
    echo "   port is free"
fi

# Final verification
echo ""
echo "4. Final verification..."
REMAINING=$(ps aux | grep -E "gebrai/dist" | grep -v grep | wc -l | tr -d ' ')
if [ "$REMAINING" -eq "0" ]; then
    echo "   ✅ All clean! No gebrai processes running."
else
    echo "   ⚠️  Warning: $REMAINING processes still running"
fi

echo ""
echo "===================================="
echo "Cleanup complete. You can now start the MCP server."
