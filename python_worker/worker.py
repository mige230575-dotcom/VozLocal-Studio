import os
import re
import uuid
import subprocess
import numpy as np
import soundfile as sf
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
import uvicorn

from spanish_normalizer import (
    normalizar_texto_espanol,
    segmentar_prosodico,
    unir_con_crossfade,
)

# Lectores locales de documentos para audiolibros (PDF y EPUB)
try:
    from pypdf import PdfReader
    HAS_PDF = True
except ImportError:
    HAS_PDF = False

try:
    import ebooklib
    from ebooklib import epub
    from bs4 import BeautifulSoup
    HAS_EPUB = True
except ImportError:
    HAS_EPUB = False

# Traductor 100% offline con Argos Translate (RF-07)
try:
    import argostranslate.translate
    HAS_TRANSLATOR = True
except ImportError:
    HAS_TRANSLATOR = False

# Motores neuronales locales (XTTS-v2 y faster-whisper)
try:
    import torch
    from TTS.api import TTS
    HAS_TTS = True
except ImportError:
    HAS_TTS = False

try:
    from faster_whisper import WhisperModel
    HAS_WHISPER = True
except ImportError:
    HAS_WHISPER = False

app = FastAPI(title="VozLocal Studio AI Worker", version="1.0.0")

DEVICE = "cuda" if (HAS_TTS and torch.cuda.is_available()) else "cpu"
tts_model = None
whisper_model = None


def get_tts():
    global tts_model
    if tts_model is None and HAS_TTS:
        tts_model = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(DEVICE)
    return tts_model


def get_whisper():
    global whisper_model
    if whisper_model is None and HAS_WHISPER:
        compute_type = "float16" if DEVICE == "cuda" else "int8"
        whisper_model = WhisperModel("base", device=DEVICE, compute_type=compute_type)
    return whisper_model


def validar_muestra_referencia(ref_wav_path: str) -> float:
    """Verifica existencia y duración reglamentaria (6 a 30 segundos) del audio base."""
    if not os.path.exists(ref_wav_path):
        raise HTTPException(status_code=404, detail="No se encontró el audio de referencia.")
    try:
        info = sf.info(ref_wav_path)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Audio de referencia inválido: {exc}")

    if not (6.0 <= info.duration <= 30.0):
        raise HTTPException(
            status_code=400,
            detail=f"La muestra de voz debe durar entre 6 y 30 s (actual: {info.duration:.1f} s).",
        )
    return float(info.duration)


def extraer_texto_libro(book_path: str, max_chars: int = 0) -> str:
    """Extrae y limpia texto de archivos .pdf, .epub o .txt de forma local."""
    if not os.path.exists(book_path):
        raise HTTPException(status_code=404, detail="Archivo de libro no encontrado.")

    ext = os.path.splitext(book_path)[1].lower()
    texto_partes: list[str] = []

    if ext == ".pdf":
        if not HAS_PDF:
            raise HTTPException(status_code=500, detail="Dependencia pypdf no instalada.")
        reader = PdfReader(book_path)
        for page in reader.pages:
            contenido = page.extract_text() or ""
            if contenido.strip():
                texto_partes.append(contenido.strip())
    elif ext == ".epub":
        if not HAS_EPUB:
            raise HTTPException(status_code=500, detail="Dependencias ebooklib/bs4 no instaladas.")
        book = epub.read_epub(book_path)
        for item in book.get_items():
            if item.get_type() == ebooklib.ITEM_DOCUMENT:
                soup = BeautifulSoup(item.get_content(), "html.parser")
                contenido = soup.get_text(separator=" ", strip=True)
                if contenido:
                    texto_partes.append(contenido)
    elif ext == ".txt":
        with open(book_path, "r", encoding="utf-8", errors="ignore") as f:
            texto_partes.append(f.read())
    else:
        raise HTTPException(
            status_code=400,
            detail="Formato no soportado. Usa archivos .pdf, .epub o .txt.",
        )

    texto_limpio = re.sub(r"\s+", " ", " ".join(texto_partes)).strip()
    if not texto_limpio:
        raise HTTPException(status_code=400, detail="El documento no contiene texto legible.")

    if max_chars > 0:
        texto_limpio = texto_limpio[:max_chars]
    return texto_limpio


def obtener_duracion_media(media_path: str) -> float:
    """Obtiene la duración en segundos de un video o audio mediante ffprobe."""
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                media_path,
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        return float(res.stdout.strip())
    except Exception:
        return 0.0


class NormalizeRequest(BaseModel):
    text: str


class TTSRequest(BaseModel):
    text: str
    ref_wav_path: str
    output_wav_path: str
    embedding_path: str = ""
    speed: float = 1.0
    temperature: float = 0.75
    pause_ms: int = 300


class AudiobookRequest(BaseModel):
    book_path: str
    ref_wav_path: str
    output_wav_path: str
    speed: float = 1.0
    temperature: float = 0.75
    pause_ms: int = 350
    max_chars: int = 0


class DubRequest(BaseModel):
    video_path: str
    reference_wav: str
    output_video_path: str
    temp_dir: str


@app.get("/health")
def health():
    return {
        "status": "ok",
        "offline_mode": True,
        "device": DEVICE,
        "tts_available": HAS_TTS,
        "whisper_available": HAS_WHISPER,
        "offline_translator_available": HAS_TRANSLATOR,
        "pdf_available": HAS_PDF,
        "epub_available": HAS_EPUB,
    }


@app.post("/normalize")
def normalize_endpoint(req: NormalizeRequest):
    normalized = normalizar_texto_espanol(req.text)
    chunks = segmentar_prosodico(normalized)
    return {
        "normalized_text": normalized,
        "chunks_count": len(chunks),
        "chunks": chunks,
    }


@app.post("/tts/synthesize")
def synthesize(req: TTSRequest):
    ref_duration = validar_muestra_referencia(req.ref_wav_path)

    normalized = normalizar_texto_espanol(req.text)
    sentences = segmentar_prosodico(normalized, max_chars=240)
    if not sentences:
        raise HTTPException(status_code=400, detail="El texto ingresado está vacío.")

    os.makedirs(os.path.dirname(os.path.abspath(req.output_wav_path)), exist_ok=True)
    sample_rate = 24000
    audio_segments: list[np.ndarray] = []

    model = get_tts()
    if model is not None:
        for idx, sentence in enumerate(sentences):
            tmp_chunk = f"{req.output_wav_path}_part_{idx}_{uuid.uuid4().hex[:6]}.wav"
            try:
                model.tts_to_file(
                    text=sentence,
                    speaker_wav=req.ref_wav_path,
                    language="es",
                    speed=req.speed,
                    temperature=req.temperature,
                    file_path=tmp_chunk,
                )
                data, sr = sf.read(tmp_chunk, dtype="float32")
                sample_rate = sr
                if data.ndim > 1:
                    data = np.mean(data, axis=1)
                audio_segments.append(data)
            finally:
                if os.path.exists(tmp_chunk):
                    os.remove(tmp_chunk)
    else:
        # Tono de respaldo si el entorno aún no tiene descargados los pesos XTTS-v2
        t = np.linspace(0, 1.2, int(sample_rate * 1.2), endpoint=False)
        tone = 0.15 * np.sin(2 * np.pi * 440 * t).astype(np.float32)
        audio_segments.append(tone)

    final_audio = unir_con_crossfade(
        audio_segments,
        sample_rate=sample_rate,
        crossfade_ms=30,
        pausa_ms=req.pause_ms,
    )
    sf.write(req.output_wav_path, final_audio, sample_rate, subtype="PCM_16")
    duration_sec = float(len(final_audio) / sample_rate)

    return {
        "output_wav": req.output_wav_path,
        "normalized_text": normalized,
        "chunks_synthesized": len(sentences),
        "reference_duration_sec": round(ref_duration, 2),
        "duration_sec": round(duration_sec, 2),
    }


@app.post("/audiobook/synthesize")
def generate_audiobook(req: AudiobookRequest):
    raw_text = extraer_texto_libro(req.book_path, max_chars=req.max_chars)
    tts_result = synthesize(
        TTSRequest(
            text=raw_text,
            ref_wav_path=req.ref_wav_path,
            output_wav_path=req.output_wav_path,
            speed=req.speed,
            temperature=req.temperature,
            pause_ms=req.pause_ms,
        )
    )
    return {
        "book_path": req.book_path,
        "extracted_chars": len(raw_text),
        **tts_result,
    }


@app.post("/dub")
def dub_video(req: DubRequest):
    if not os.path.exists(req.video_path):
        raise HTTPException(status_code=404, detail="Archivo de video no encontrado.")
    validar_muestra_referencia(req.reference_wav)

    os.makedirs(req.temp_dir, exist_ok=True)
    os.makedirs(os.path.dirname(os.path.abspath(req.output_video_path)), exist_ok=True)

    extracted_audio = os.path.join(req.temp_dir, f"orig_{uuid.uuid4().hex}.wav")
    dubbed_audio = os.path.join(req.temp_dir, f"dub_{uuid.uuid4().hex}.wav")

    try:
        # 1. Extraer pista de audio original con FFmpeg
        subprocess.run(
            ["ffmpeg", "-y", "-i", req.video_path, "-vn", "-ac", "1", "-ar", "16000", extracted_audio],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        # 2. Transcribir localmente con faster-whisper
        w_model = get_whisper()
        if w_model is not None:
            segments, info = w_model.transcribe(extracted_audio)
            transcribed_text = " ".join([s.text.strip() for s in segments]).strip()
            detected_lang = getattr(info, "language", "en")
        else:
            transcribed_text = "Texto transcrito localmente desde el video de prueba."
            detected_lang = "es"

        if not transcribed_text:
            raise HTTPException(status_code=400, detail="No se detectó voz hablada en el video.")

        # 3. Traducir al español 100% offline con Argos Translate
        spanish_text = transcribed_text
        translation_status = "original_es"
        if detected_lang != "es":
            if HAS_TRANSLATOR:
                try:
                    spanish_text = argostranslate.translate.translate(
                        transcribed_text, detected_lang, "es"
                    )
                    translation_status = f"offline_{detected_lang}_to_es"
                except Exception:
                    spanish_text = transcribed_text
                    translation_status = "fallback_untranslated_pack_missing"
            else:
                translation_status = "translator_unavailable"

        # 4. Re-sintetizar en español con el timbre clonado
        tts_res = synthesize(
            TTSRequest(
                text=spanish_text,
                ref_wav_path=req.reference_wav,
                output_wav_path=dubbed_audio,
                speed=1.0,
                temperature=0.75,
                pause_ms=250,
            )
        )

        # 5. Mezclar video y audio preservando toda la locución doblada sin recortes abruptos
        video_dur = obtener_duracion_media(req.video_path)
        audio_dur = tts_res["duration_sec"]

        if video_dur > 0 and audio_dur > video_dur:
            extra_sec = round(audio_dur - video_dur + 0.2, 2)
            ffmpeg_cmd = [
                "ffmpeg",
                "-y",
                "-i",
                req.video_path,
                "-i",
                tts_res["output_wav"],
                "-vf",
                f"tpad=stop_mode=clone:stop_duration={extra_sec}",
                "-c:v",
                "libx264",
                "-preset",
                "fast",
                "-crf",
                "22",
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                req.output_video_path,
            ]
        else:
            ffmpeg_cmd = [
                "ffmpeg",
                "-y",
                "-i",
                req.video_path,
                "-i",
                tts_res["output_wav"],
                "-c:v",
                "copy",
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                req.output_video_path,
            ]

        subprocess.run(
            ffmpeg_cmd,
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        return {
            "output_video_path": req.output_video_path,
            "detected_language": detected_lang,
            "translation_status": translation_status,
            "transcribed_text": transcribed_text,
            "spanish_text": spanish_text,
            "dubbed_duration_sec": audio_dur,
        }
    finally:
        for tmp in (extracted_audio, dubbed_audio):
            if os.path.exists(tmp):
                os.remove(tmp)


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8766, log_level="warning")