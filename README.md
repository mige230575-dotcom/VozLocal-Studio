# VozLocal Studio v1.0.0

Herramienta de escritorio 100% offline para clonación vocal, síntesis de texto a voz (TTS) en español, generación de audiolibros y doblaje de video con preservación de timbre.

## Arquitectura Híbrida

* **Interfaz y contenedor nativo:** Tauri v2 + Rust + React / TypeScript (instalador ligero menor a 25 MB).
* **Motor neuronal local (REST API en `127.0.0.1:8766`):** FastAPI + Coqui XTTS-v2 (clonación vocal en español con muestras de 6 a 30 s) + `faster-whisper` (transcripción local) + `argostranslate` (traducción offline) + FFmpeg.
* **Normalización lingüística en español:** Expansión automática de números, decimales, porcentajes, monedas (`$`, `€`), fechas, siglas (`CPU`, `GPU`, `API`, `MCP`, `PDF`, `EPUB`) y abreviaturas mediante `spanish_normalizer.py`.
* **Puente MCP:** Servidor JSON-RPC (`python_worker/mcp_server.py`) compatible con Claude Desktop.
* **Cumplimiento ético:** Aviso obligatorio de consentimiento y uso responsable antes de habilitar la síntesis o clonación vocal.

## Instalación y Ejecución del Entorno Local

1. Ejecutar el instalador ligero `VozLocal Studio_1.0.0_x64-setup.exe`.
2. Configurar el entorno de Python para el worker neuronal:
   ```bash
   cd python_worker
   python -m venv .venv
   .venv\Scripts\activate
   pip install -r requirements.txt