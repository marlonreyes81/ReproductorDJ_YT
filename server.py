#!/usr/bin/env python3
"""NeonMix - Servidor HTTP local con endpoint de apagado."""

import http.server
import os
import re
import signal
import sys
import json

PORT = 8000
DIRECTORY = os.path.dirname(os.path.abspath(__file__))


class NeonMixHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def do_POST(self):
        if self.path == '/shutdown':
            # Solo aceptar el apagado desde la propia interfaz local.
            # Si la peticion trae un Origin externo (otra web abierta en el
            # navegador), se rechaza para evitar apagados no deseados.
            origin = self.headers.get('Origin', '')
            if origin and not re.match(r'^https?://(localhost|127\.0\.0\.1)(:\d+)?$', origin):
                self.send_error(403)
                return

            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps({"status": "ok"}).encode())
            print("\n  Servidor detenido desde la interfaz web.\n")
            os.kill(os.getpid(), signal.SIGTERM)
        else:
            self.send_error(404)

    def log_message(self, format, *args):
        # Silenciar peticiones normales; registrar solo errores (codigos 4xx/5xx).
        try:
            status = str(args[1])
            if status and status[0] in ('4', '5'):
                super().log_message(format, *args)
        except (IndexError, ValueError):
            pass


if __name__ == '__main__':
    with http.server.HTTPServer(('', PORT), NeonMixHandler) as httpd:
        print(f"  Servidor NeonMix corriendo en http://localhost:{PORT}")
        try:
            httpd.serve_forever()
        except (KeyboardInterrupt, SystemExit):
            pass
        finally:
            httpd.server_close()
