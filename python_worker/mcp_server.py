import sys
import json
import requests

WORKER_URL = "http://127.0.0.1:8766"

TOOLS = [
    {
        "name": "vozlocal_health",
        "description": "Verifica el estado del motor local VozLocal Studio (GPU/CPU, XTTS-v2, Whisper y traductor offline).",
        "inputSchema": {
            "type": "object",
            "properties": {},
        },
    },
    {
        "name": "vozlocal_normalize_spanish",
        "description": "Normaliza texto en español expandiendo números, fechas, monedas, siglas y abreviaturas.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "text": {"type": "string", "description": "Texto en español a normalizar."}
            },
            "required": ["text"],
        },
    },
    {
        "name": "vozlocal_synthesize_tts",
        "description": "Sintetiza voz clonada 100% offline en español a partir de una muestra WAV de 6 a 30 segundos.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "text": {"type": "string", "description": "Texto a narrar."},
                "ref_wav_path": {"type": "string", "description": "Ruta absoluta al WAV de referencia (6-30 s)."},
                "output_wav_path": {"type": "string", "description": "Ruta absoluta del WAV de salida."},
                "speed": {"type": "number", "default": 1.0},
                "temperature": {"type": "number", "default": 0.75},
            },
            "required": ["text", "ref_wav_path", "output_wav_path"],
        },
    },
    {
        "name": "vozlocal_generate_audiobook",
        "description": "Convierte un documento PDF, EPUB o TXT local en un audiolibro WAV con voz clonada en español.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "book_path": {"type": "string", "description": "Ruta al archivo .pdf, .epub o .txt."},
                "ref_wav_path": {"type": "string", "description": "Ruta al WAV de referencia (6-30 s)."},
                "output_wav_path": {"type": "string", "description": "Ruta del audiolibro WAV de salida."},
                "max_chars": {"type": "integer", "default": 0, "description": "Límite opcional de caracteres (0 = completo)."},
            },
            "required": ["book_path", "ref_wav_path", "output_wav_path"],
        },
    },
    {
        "name": "vozlocal_dub_video",
        "description": "Dobla un video local al español preservando el timbre de voz de referencia usando Whisper y FFmpeg.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "video_path": {"type": "string", "description": "Ruta al video original."},
                "reference_wav": {"type": "string", "description": "Ruta al WAV de referencia (6-30 s)."},
                "output_video_path": {"type": "string", "description": "Ruta al video doblado de salida."},
                "temp_dir": {"type": "string", "description": "Carpeta temporal para pistas intermedias."},
            },
            "required": ["video_path", "reference_wav", "output_video_path", "temp_dir"],
        },
    },
]


def send_response(msg: dict) -> None:
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def call_worker(name: str, args: dict) -> dict:
    try:
        if name == "vozlocal_health":
            resp = requests.get(f"{WORKER_URL}/health", timeout=10)
        elif name == "vozlocal_normalize_spanish":
            resp = requests.post(f"{WORKER_URL}/normalize", json=args, timeout=30)
        elif name == "vozlocal_synthesize_tts":
            resp = requests.post(f"{WORKER_URL}/tts/synthesize", json=args, timeout=600)
        elif name == "vozlocal_generate_audiobook":
            resp = requests.post(f"{WORKER_URL}/audiobook/synthesize", json=args, timeout=1800)
        elif name == "vozlocal_dub_video":
            resp = requests.post(f"{WORKER_URL}/dub", json=args, timeout=1800)
        else:
            return {"error": f"Herramienta desconocida: {name}"}

        resp.raise_for_status()
        return resp.json()
    except requests.exceptions.ConnectionError:
        return {
            "error": "No se pudo conectar con VozLocal Worker en 127.0.0.1:8766. Inicia VozLocal Studio o worker.py primero."
        }
    except Exception as exc:
        return {"error": str(exc)}


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue

        req_id = req.get("id")
        method = req.get("method", "")
        params = req.get("params", {})

        if method == "initialize":
            send_response(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "protocolVersion": "2024-11-05",
                        "capabilities": {"tools": {}},
                        "serverInfo": {"name": "vozlocal-studio-mcp", "version": "1.0.0"},
                    },
                }
            )
        elif method == "notifications/initialized":
            continue
        elif method == "tools/list":
            send_response(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {"tools": TOOLS},
                }
            )
        elif method == "tools/call":
            tool_name = params.get("name", "")
            tool_args = params.get("arguments", {})
            output = call_worker(tool_name, tool_args)
            is_err = "error" in output
            send_response(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [
                            {
                                "type": "text",
                                "text": json.dumps(output, ensure_ascii=False, indent=2),
                            }
                        ],
                        "isError": is_err,
                    },
                }
            )
        elif req_id is not None:
            send_response(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Método no soportado: {method}"},
                }
            )


if __name__ == "__main__":
    main()