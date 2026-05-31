#!/bin/bash
cd "$(dirname "$0")"

PORT=8000
URL="http://localhost:$PORT"

# Iniciar el servidor en segundo plano
python3 server.py &
SERVER_PID=$!

echo "  Servidor NeonMix iniciando (PID: $SERVER_PID)..."

# Esperar a que el servidor esté listo
for i in {1..10}; do
    if curl -s "$URL" > /dev/null 2>&1; then
        echo "  Servidor listo en $URL"
        break
    fi
    sleep 0.5
done

# Abrir en el navegador disponible
if command -v google-chrome &> /dev/null; then
    google-chrome --app="$URL" --window-size=1280,800 &
elif command -v chromium &> /dev/null; then
    chromium --app="$URL" --window-size=1280,800 &
elif command -v chromium-browser &> /dev/null; then
    chromium-browser --app="$URL" --window-size=1280,800 &
elif command -v firefox &> /dev/null; then
    firefox "$URL" &
else
    xdg-open "$URL" &
fi

echo "  NeonMix abierto. Cierra la ventana del navegador o presiona Ctrl+C para detener."

# Esperar a que el servidor termine (Ctrl+C o shutdown desde la web)
wait $SERVER_PID
